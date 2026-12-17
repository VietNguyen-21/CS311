import json
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta
from email.utils import formatdate

import httpx
import pytest
from pydantic import BaseModel

from veribrief.core.config import Credentials
from veribrief.core.models import Article, Profile, RunOptions
from veribrief.core.net import RequestBudget
from veribrief.rag.pipeline import Pipeline
from veribrief.rag.providers import ProviderError, ProviderSession
from veribrief.services.dto import BriefOptions

NOW = datetime(2026, 12, 16, tzinfo=UTC)
CREDS = Credentials(llm_api_key="synthetic-budget-test-key")
STORIES = {
    "atlas": ("The Atlas retrieval service tests search quality.", "The team published the test results."),
    "ember": ("The Ember storage engine supports snapshots.", "Restoring a snapshot takes two minutes."),
    "orbit": ("The Orbit compiler improved build times.", "The changes landed in the beta release."),
}
BLOCK_REASON = "Invalid or omitted verifier pointer; blocked"
BLOCK_WARNING = "The verifier blocked claims with missing, duplicate or invalid source decisions."


def completion(output):
    return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(output)}}]})


def test_brief_defaults_keep_research_defaults_and_dev_overrides():
    defaults = BriefOptions()
    assert (defaults.top_k, defaults.multi_agent, defaults.max_rounds) == (5, False, 1)
    research = RunOptions()
    assert (research.top_k, research.multi_agent, research.max_rounds) == (10, True, 2)
    override = BriefOptions(top_k=20, multi_agent=True, max_rounds=2).to_run_options(NOW)
    assert (override.top_k, override.multi_agent, override.max_rounds) == (20, True, 2)


@pytest.fixture
def live_pipeline():
    articles = [
        Article(
            id=article_id,
            title=f"{article_id.title()} technology",
            content=" ".join(parts),
            source="Test fixture",
            url=f"https://example.test/{article_id}",
            published_at=NOW - timedelta(days=1),
        )
        for article_id, parts in STORIES.items()
    ]
    profile = Profile(id="tech", name="Technology", interests=["technology"])

    def run(handler, *, credentials=CREDS):
        options = BriefOptions(language="vi").to_run_options(NOW)
        with closing(ProviderSession(credentials, transport=httpx.MockTransport(handler))) as session:
            pipeline = Pipeline(articles, profile, options, credentials, session)
            result = pipeline.execute(include_diagnostics=True)
            assert result.status == "completed", result.error
            return result

    return run


def request_data(request):
    inner = json.loads(json.loads(request.content)["messages"][1]["content"])
    return inner["output_schema"]["title"], inner["data"]


def supported_decision(claim, sources):
    (article_id,) = claim["article_ids"]
    source = sources[article_id]
    pointer = [
        {"article_id": article_id, "sentence_id": s["id"]}
        for s in source["sentences"]
        if s["text"] == claim["text"]
    ]
    return {
        "claim_id": claim["id"],
        "verdict": "supported" if pointer else "not_mentioned",
        "confidence": 0.9,
        "reason": "Checked source",
        "evidence": pointer,
    }


def test_default_live_pipeline_uses_five_calls_across_multiple_items(live_pipeline):
    edits = {}
    verifier_claim_ids = []
    rejected_draft = "The products were discontinued yesterday."

    def handler(request):
        schema, data = request_data(request)
        if schema == "BatchOutput":
            assert {a["article_id"] for a in data["articles"]} == STORIES.keys()
            return completion({"items": [
                {
                    "article_id": aid,
                    "summary": parts[0] if aid == "orbit" else f"{parts[0]} {rejected_draft}",
                }
                for aid, parts in STORIES.items()
            ]})
        if schema == "VerificationOutput":
            verifier_claim_ids.append({c["text"]: c["id"] for c in data["claims"]})
            sources = {source["article_id"]: source for source in data["sources"]}
            assert sources.keys() == STORIES.keys()
            return completion({"decisions": [supported_decision(c, sources) for c in data["claims"]]})
        if schema == "BatchEditOutput":
            for item_id, item in data["items"].items():
                lead, bad = item["claims"]
                assert bad["text"] == rejected_draft and bad["verdict"] == "not_mentioned"
                (parts,) = [parts for parts in STORIES.values() if parts[0] == lead["text"]]
                assert item["source"] == " ".join(parts)
                edits[item_id] = {"summary": item["source"]}
            assert len(edits) == 2
            return completion({"items": edits})
        if schema == "BatchTranslationOutput":
            assert len(data["items"]) == 3
            assert all(rejected_draft not in item["verified_english"] for item in data["items"].values())
            return completion({"items": {item_id: {"translation": "Bản dịch."} for item_id in data["items"]}})
        pytest.fail(f"Unexpected stage schema: {schema}")

    result = live_pipeline(handler)
    assert [u.stage for u in result.usage] == ["single_agent_writer", "verify", "editor", "verify", "translation"]
    assert result.metrics["api_calls"] == 5
    assert [r["verifier_retry_claims"] for r in result.decisions if r["stage"] == "verification"] == [0, 0]
    first_pass, second_pass = verifier_claim_ids
    assert rejected_draft in first_pass and rejected_draft not in second_pass
    by_article = {item.article_ids[0]: item for item in result.items}
    for aid, parts in STORIES.items():
        item = by_article[aid]
        assert item.summary == " ".join(parts if aid != "orbit" else parts[:1])
        assert item.translation == "Bản dịch."
        if aid != "orbit":
            assert first_pass[parts[0]] != second_pass[parts[0]]
            assert parts[1] in second_pass


@pytest.mark.parametrize(
    "fault",
    [
        "scope", "omitted", "duplicate", "repeated_pointer", "empty_supported", "empty_contradicted",
        "past_end", "negative", "malformed_pointer", "unknown_article",
    ],
)
def test_live_verifier_blocks_only_defective_claim_and_keeps_valid_claims(live_pipeline, fault):
    target = STORIES["atlas"][1]
    translation_omitted = STORIES["ember"][0]
    verifier_calls = 0

    def handler(request):
        nonlocal verifier_calls
        schema, data = request_data(request)
        if schema == "BatchOutput":
            return completion({"items": [
                {"article_id": a["article_id"], "summary": a["text"]} for a in data["articles"]
            ]})
        if schema == "VerificationOutput":
            verifier_calls += 1
            sources = {source["article_id"]: source for source in data["sources"]}
            if verifier_calls == 2:
                assert sources.keys() == {"atlas"}
                assert [(c["text"], c["article_ids"]) for c in data["claims"]] == [(target, ["atlas"])]
            decisions = []
            for claim in data["claims"]:
                decision = supported_decision(claim, sources)
                if claim["text"] == target:
                    assert verifier_calls in {1, 2} and claim["article_ids"] == ["atlas"]
                    if fault == "omitted":
                        continue
                    pointer = decision["evidence"][0]
                    if fault == "duplicate":
                        decisions.append(decision)
                    elif fault == "repeated_pointer":
                        decision["evidence"].append(pointer.copy())
                    elif fault in {"empty_supported", "empty_contradicted"}:
                        decision["evidence"] = []
                        decision["verdict"] = "contradicted" if fault == "empty_contradicted" else "supported"
                    elif fault == "scope":
                        pointer["article_id"] = "ember"
                    elif fault == "unknown_article":
                        pointer["article_id"] = "unlisted"
                    elif fault == "malformed_pointer":
                        pointer["sentence_id"] = True
                    else:
                        pointer["sentence_id"] = -1 if fault == "negative" else 2
                elif claim["text"] == STORIES["atlas"][0]:
                    decision["evidence"].append({"article_id": "atlas", "sentence_id": 1})
                decisions.append(decision)
            decisions.append({"claim_id": "unknown"})
            return completion({"decisions": decisions})
        if schema == "BatchEditOutput":
            (item,) = data["items"].values()
            assert item["source"] == " ".join(STORIES["atlas"])
            return completion({"items": {}})
        if schema == "BatchTranslationOutput":
            return completion({"items": {
                item_id: {"translation": "Bản dịch."}
                for item_id, item in data["items"].items()
                if translation_omitted not in item["verified_english"]
            }})
        pytest.fail(f"Unexpected stage schema: {schema}")

    result = live_pipeline(handler)
    assert verifier_calls == 3
    items = {item.article_ids[0]: item for item in result.items}
    valid, blocked = items["atlas"].initial_claims
    assert valid.verdict == "supported" and valid.confidence == 0.9
    assert [(e.article_id, e.sentence_id) for e in valid.evidence] == [("atlas", 0), ("atlas", 1)]
    assert blocked.text == target
    assert (blocked.verdict, blocked.confidence, blocked.evidence) == ("unclear", 0.0, [])
    assert blocked.reason == BLOCK_REASON and blocked.verifier == "llm"
    assert items["atlas"].summary == valid.text and items["atlas"].claims == [valid]
    assert all(item.summary == " ".join(STORIES[aid]) for aid, item in items.items() if aid != "atlas")
    assert result.metrics["published_claim_count"] == 5
    records = [r for r in result.decisions if r["stage"] == "verification"]
    assert [(r["blocked_claim_count"], r["verifier_retry_claims"]) for r in records] == [(1, 1), (0, 0)]
    assert result.warnings.count(BLOCK_WARNING) == 1
    assert sum("translation omitted 1" in warning for warning in result.warnings) == 1
    assert not items["ember"].translation and items["atlas"].translation and items["orbit"].translation


@pytest.mark.parametrize("retry_result", ["recovered", "http_error", "budget"])
def test_verifier_retries_only_blocked_claims_and_keeps_first_pass_on_error(live_pipeline, retry_result):
    omitted = STORIES["atlas"][1]
    out_of_range = STORIES["ember"][1]
    blocked = {omitted, out_of_range}
    first_claims = []
    first_sources = {}
    prompts = []
    final_claims = [text for parts in STORIES.values() for text in parts]
    if retry_result != "recovered":
        final_claims = [text for text in final_claims if text not in blocked]

    def handler(request):
        schema, data = request_data(request)
        if schema == "BatchOutput":
            return completion({"items": [
                {"article_id": a["article_id"], "summary": a["text"]} for a in data["articles"]
            ]})
        if schema == "VerificationOutput":
            prompts.append(json.loads(request.content)["messages"][0]["content"])
            sources = {source["article_id"]: source for source in data["sources"]}
            decisions = [supported_decision(c, sources) for c in data["claims"]]
            if len(prompts) == 1:
                first_claims.extend(data["claims"])
                first_sources.update(sources)
                by_text = {claim["text"]: decision for claim, decision in zip(first_claims, decisions, strict=True)}
                by_text[out_of_range]["evidence"][0]["sentence_id"] = 2
                return completion({"decisions": [row for text, row in by_text.items() if text != omitted]})
            if len(prompts) == 2:
                assert prompts[1] == prompts[0]
                assert data["claims"] == [c for c in first_claims if c["text"] in blocked]
                assert sources == {aid: first_sources[aid] for aid in ("atlas", "ember")}
                if retry_result == "http_error":
                    return httpx.Response(400)
                assert retry_result == "recovered"
            else:
                assert retry_result == "http_error" and len(prompts) == 3
                assert {c["text"] for c in data["claims"]} == set(final_claims)
            return completion({"decisions": decisions})
        if schema == "BatchEditOutput":
            assert retry_result == "http_error"
            return completion({"items": {}})
        if schema == "BatchTranslationOutput":
            return completion({"items": {item_id: {"translation": "Bản dịch."} for item_id in data["items"]}})
        pytest.fail(f"Unexpected stage schema: {schema}")

    credentials = CREDS.model_copy(update={"max_calls": 2}) if retry_result == "budget" else CREDS
    result = live_pipeline(handler, credentials=credentials)
    assert len(prompts) == {"recovered": 2, "http_error": 3, "budget": 1}[retry_result]
    first_record = next(r for r in result.decisions if r["stage"] == "verification")
    assert first_record["verifier_retry_claims"] == 2
    assert first_record["blocked_claim_count"] == (0 if retry_result == "recovered" else 2)
    assert result.warnings.count(BLOCK_WARNING) == (0 if retry_result == "recovered" else 1)
    published = [c for item in result.items for c in item.claims]
    assert {c.text for c in published} == set(final_claims)
    assert result.metrics["published_claim_count"] == len(final_claims)
    for item in result.items:
        for claim in item.claims:
            (evidence,) = claim.evidence
            assert evidence.quote == STORIES[evidence.article_id][evidence.sentence_id] == claim.text
    if retry_result == "budget":
        assert "Vietnamese translation omitted 3 stories." in result.warnings
        assert result.metrics["api_calls"] == 2


class Output(BaseModel):
    ok: bool


@pytest.mark.parametrize(("status", "header", "expected"), [
    (429, "1", 1.0),
    (503, formatdate(1_700_000_001, usegmt=True), 1.0),
    (429, formatdate(1_699_999_999, usegmt=True), 0.0),
    (429, None, 0.3),
])
def test_provider_retries_with_retry_after_or_backoff(monkeypatch, status, header, expected):
    monkeypatch.setattr(time, "time", lambda: 1_700_000_000)
    pauses = []
    monkeypatch.setattr(RequestBudget, "pause", lambda _, delay: pauses.append(delay))
    headers = {"Retry-After": header} if header else {}
    responses = iter([httpx.Response(status, headers=headers), completion({"ok": True})])
    with closing(ProviderSession(CREDS, httpx.MockTransport(lambda _: next(responses)))) as session:
        assert session.structured("test", "Return ok", {}, Output).ok
        assert session.calls == 2
    assert pauses == [pytest.approx(expected)]


def test_retry_after_beyond_deadline_returns_rate_limit_immediately(monkeypatch):
    monkeypatch.setattr(RequestBudget, "pause", lambda *_: pytest.fail("Wait does not fit the budget"))
    with closing(ProviderSession(
        CREDS,
        httpx.MockTransport(lambda _: httpx.Response(429, headers={"Retry-After": "10"})),
        deadline=time.monotonic() + 5,
    )) as session:
        with pytest.raises(ProviderError) as error:
            session.structured("test", "Return ok", {}, Output)
        assert session.calls == 1
    assert error.value.kind == "rate_limit"


@pytest.mark.parametrize("header", ["86400", formatdate(4_000_000_000, usegmt=True)])
def test_retry_after_beyond_cap_returns_rate_limit_without_deadline(monkeypatch, header):
    pauses = []
    monkeypatch.setattr(RequestBudget, "pause", lambda _, delay: pauses.append(delay))
    with closing(ProviderSession(
        CREDS, httpx.MockTransport(lambda _: httpx.Response(429, headers={"Retry-After": header})),
    )) as session:
        with pytest.raises(ProviderError) as error:
            session.structured("test", "Return ok", {}, Output)
        assert session.calls == 1
    assert error.value.kind == "rate_limit" and not pauses


@pytest.mark.parametrize(("response", "kind"), [
    (httpx.Response(200, text="invalid JSON"), "schema_error"),
    (completion({"invalid": True}), "schema_error"),
    (httpx.ReadTimeout("Private transport details"), "timeout"),
])
def test_provider_schema_and_timeout_kinds(monkeypatch, response, kind):
    monkeypatch.setattr(RequestBudget, "pause", lambda *_: None)

    def handler(_):
        if isinstance(response, Exception):
            raise response
        return response

    with closing(ProviderSession(CREDS, httpx.MockTransport(handler))) as session:
        with pytest.raises(ProviderError) as error:
            session.structured("test", "Return ok", {}, Output)
    assert error.value.kind == kind
    assert "Private transport details" not in str(error.value)


def test_expired_provider_deadline_is_timeout():
    with closing(ProviderSession(
        CREDS,
        httpx.MockTransport(lambda _: pytest.fail("Expired request reached the transport")),
        deadline=time.monotonic() - 1,
    )) as session:
        with pytest.raises(ProviderError) as error:
            session.structured("test", "Return ok", {}, Output)
    assert error.value.kind == "timeout"


def test_retry_does_not_wait_after_last_allowed_call(monkeypatch):
    monkeypatch.setattr(RequestBudget, "pause", lambda *_: pytest.fail("Call budget is exhausted"))
    credentials = CREDS.model_copy(update={"max_calls": 1})
    with closing(ProviderSession(
        credentials, httpx.MockTransport(lambda _: httpx.Response(429, headers={"Retry-After": "1"})),
    )) as session:
        with pytest.raises(ProviderError) as error:
            session.structured("test", "Return ok", {}, Output)
        assert error.value.kind == "rate_limit"
        with pytest.raises(ProviderError) as error:
            session.structured("test", "Return ok", {}, Output)
        assert error.value.kind == "budget"
        assert session.calls == 1
