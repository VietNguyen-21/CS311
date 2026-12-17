"""Offline reproductions from the Phase 2 RAG review."""

import json
import logging
import unicodedata
from collections import UserDict
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from pydantic import SecretStr

from veribrief import Article, Credentials, Profile, RunOptions, run_rag
from veribrief.rag.pipeline import Pipeline
from veribrief.rag.providers import ProviderError, ProviderSession
from veribrief.rag.retrieval import CorpusIndex, expanded_interests, expanded_query
from veribrief.storage import MemoryRepository, SQLiteRepository

NOW = datetime(2026, 10, 14, tzinfo=UTC)
LEAD = "The team deployed 120 solar panels at the new microgrid."
DRAFT = "Private draft sentinel will never appear in a public result."
OPTIONS = RunOptions(dataset="live", mode="demo", backend="local", as_of=NOW)
LIVE = OPTIONS.model_copy(update={"mode": "live"})
PROFILE = Profile(id="solar", name="Reader", interests=["solar"])
CREDS = Credentials(
    llm_api_key="offline-llm-token",
    jev_api_key="offline-jev-token",
    llm_base_url="https://provider.example/private-llm-path",
    jev_base_url="https://jev.example/private-jev-path",
    llm_model="configured-small",
    llm_large_model="configured-large",
    jev_model="configured-jev",
)


def article(aid, title="Solar microgrid", content=LEAD, *, days_ago=1, url=None):
    return Article(
        id=aid, title=title, content=content, published_at=NOW - timedelta(days=days_ago),
        fetched_at=NOW, source="Offline fixture", url=url or f"https://example.test/{aid}",
    )


def llm_response(request, *, draft=LEAD, usage=None):
    body = json.loads(request.content)
    schema = json.loads(body["messages"][1]["content"])["output_schema"]["title"]
    output = {"summary": draft} if schema == "DraftOutput" else {"claims": [LEAD]}
    return httpx.Response(200, json={
        "model": "provider-reported-model",
        "choices": [{"message": {"content": json.dumps(output)}, "finish_reason": "stop"}],
        "usage": usage if usage is not None else {
            "prompt_tokens": 4, "completion_tokens": 2, "provider_note": CREDS.jev_base_url,
        },
    })


def assert_no_echo(serialized):
    for secret in ("offline-llm-token", "offline-jev-token", CREDS.llm_base_url, CREDS.jev_base_url):
        assert secret not in serialized


@pytest.mark.parametrize("large", [False, True])
def test_llm_telemetry_uses_configured_model_in_events_history_and_diagnostics(large):
    content = LEAD + (" Reference notes: " + "solar " * 1200 if large else "")
    session = ProviderSession(CREDS, httpx.MockTransport(llm_response))
    try:
        pipeline = Pipeline([article("solar", content=content)], PROFILE, LIVE, CREDS, session)
        events = list(pipeline.stream())
    finally:
        session.close()

    assert events[-1]["status"] == "completed"
    expected = CREDS.llm_large_model if large else CREDS.llm_model
    assert [usage.model for usage in pipeline.run.usage] == [expected, CREDS.llm_model]
    assert [(usage.input_tokens, usage.output_tokens) for usage in pipeline.run.usage] == [(4, 2), (4, 2)]
    stored = pipeline.store.get_run(pipeline.run.run_id)
    assert stored is not None
    assert_no_echo(json.dumps(events) + stored.model_dump_json() + pipeline.run.model_dump_json())


@pytest.mark.parametrize("malformed", [False, True])
def test_jev_telemetry_validates_usage_and_ignores_provider_metadata(malformed):
    def handler(request):
        question = json.loads(request.content)["questions"]["decision"]
        answer = {"score": 3} if question["type"] == "score" else {"choice": "supported", "confidence": 1}
        return httpx.Response(200, json={
            "model": "provider-reported-jev-model",
            "answers": {"decision": answer},
            "usage": {"input_tokens": "4" if malformed else 4, "output_tokens": 2, "note": CREDS.jev_base_url},
        })

    session = ProviderSession(CREDS, httpx.MockTransport(handler))
    try:
        options = OPTIONS.model_copy(update={"backend": "jev", "verify": False})
        pipeline = Pipeline([article("solar")], PROFILE, options, CREDS, session)
        events = list(pipeline.stream())
    finally:
        session.close()

    assert events[-1]["status"] == ("failed" if malformed else "completed")
    if malformed:
        assert events[-2]["code"] == "provider_error"
    else:
        assert [usage.model for usage in pipeline.run.usage] == [CREDS.jev_model]
    stored = pipeline.store.get_run(pipeline.run.run_id)
    assert stored is not None
    assert_no_echo(json.dumps(events) + stored.model_dump_json() + pipeline.run.model_dump_json())


@pytest.mark.parametrize("usage", [{"prompt_tokens": DRAFT}, {"prompt_tokens": True}, {"prompt_tokens": None}, DRAFT])
def test_malformed_llm_usage_cannot_publish_drafts_or_details(usage):
    def handler(request):
        if "ClaimOutput" in request.content.decode():
            return llm_response(request, usage=usage)
        return llm_response(request, draft=DRAFT)

    session = ProviderSession(CREDS, httpx.MockTransport(handler))
    try:
        pipeline = Pipeline([article("solar")], PROFILE, LIVE, CREDS, session)
        events = list(pipeline.stream())
    finally:
        session.close()

    assert events[-1]["status"] == "failed"
    stored = pipeline.store.get_run(pipeline.run.run_id)
    assert stored is not None
    assert "Private draft sentinel" not in json.dumps(events) + stored.model_dump_json()
    assert pipeline.run.error == stored.error == events[-2]["message"]
    assert events[-2]["code"] == "provider_error"
    assert DRAFT not in pipeline.run.error


def test_http_logs_strip_private_request_url(caplog):
    session = ProviderSession(CREDS, httpx.MockTransport(llm_response))
    try:
        with caplog.at_level(logging.INFO, logger="httpx"):
            Pipeline([article("solar")], PROFILE, LIVE, CREDS, session).execute()
        with caplog.at_level(logging.DEBUG, logger="httpcore.connection"):
            logging.getLogger("httpcore.connection").debug(
                "request url=%s", "https://user:password@provider.example/private-llm-path?token=hidden",
            )
    finally:
        session.close()

    assert any(record.name == "httpx" for record in caplog.records)
    assert any(record.name == "httpcore.connection" for record in caplog.records)
    assert "https://provider.example" in caplog.text
    assert "private-llm-path" not in caplog.text
    assert "password" not in caplog.text
    assert "token=hidden" not in caplog.text


def test_http_logs_strip_apostrophe_paths_from_url_args_and_formatted_messages(caplog):
    credentials = CREDS.model_copy(update={"llm_base_url": "https://provider.example/client'private-segment"})

    def handler(request):
        transport_logger = logging.getLogger("httpcore.connection")
        transport_logger.debug("Transport URL %s", str(request.url))
        transport_logger.debug("Named transport URL %(url)s", UserDict(url=request.url))
        transport_logger.debug(f"Formatted transport URL {request.url}")
        return llm_response(request)

    session = ProviderSession(credentials, httpx.MockTransport(handler))
    try:
        with caplog.at_level(logging.INFO, logger="httpx"), caplog.at_level(logging.DEBUG, logger="httpcore.connection"):
            run = Pipeline([article("solar")], PROFILE, LIVE, credentials, session).execute()
    finally:
        session.close()

    assert run.status == "completed"
    messages = [(record.name, record.getMessage()) for record in caplog.records]
    assert any(name == "httpx" and "https://provider.example" in message for name, message in messages)
    assert ("httpcore.connection", "Transport URL https://provider.example") in messages
    assert ("httpcore.connection", "Named transport URL https://provider.example") in messages
    assert ("httpcore.connection", "Formatted transport URL https://provider.example") in messages
    assert "private-segment" not in caplog.text
    assert "/chat/completions" not in caplog.text
    assert all("private-segment" not in repr(record.args) for record in caplog.records)


def llm_decision_response(request, field, *, encode_content=json.dumps):
    data = json.loads(json.loads(request.content)["messages"][1]["content"])
    schema = data["output_schema"]["title"]
    reason = request.headers["Authorization"]
    if schema == "RankedOutput":
        output = {"scores": [{
            "article_id": "solar", "score": 1, "reason": reason if field == "ranking_reason" else "Solar fit",
        }]}
    elif schema == "VerificationOutput":
        output = {"decisions": [{
            "claim_id": data["data"]["claims"][0]["id"],
            "verdict": "supported",
            "confidence": 1,
            "reason": reason if field == "claims[].reason" else "Source match",
            "evidence": [{"article_id": "solar", "sentence_id": 0}],
        }]}
    else:
        return llm_response(request)
    return httpx.Response(200, json={"choices": [{"message": {"content": encode_content(output)}}]})


@pytest.mark.parametrize("field", ["ranking_reason", "claims[].reason"])
def test_llm_decision_reasons_cannot_echo_the_authorization_key(field):
    def handler(request):
        return llm_decision_response(request, field)

    options = LIVE.model_copy(update={"backend": "llm"})
    session = ProviderSession(CREDS, httpx.MockTransport(handler))
    try:
        pipeline = Pipeline([article("solar")], PROFILE, options, CREDS, session)
        events = list(pipeline.stream())
    finally:
        session.close()

    stored = pipeline.store.get_run(pipeline.run.run_id)
    assert stored is not None
    assert_no_echo(pipeline.run.model_dump_json() + json.dumps(events) + stored.model_dump_json())
    assert pipeline.run.status == stored.status == events[-1]["status"] == "failed"
    assert events[-2]["stage"] == ("rank" if field == "ranking_reason" else "verifier")
    assert events[-2]["code"] == "provider_error"
    assert events[-2]["message"] == pipeline.run.error == stored.error == "API response contained confidential data"


@pytest.fixture(params=["memory", "sqlite"])
def echo_repository(request, tmp_path):
    def clock():
        return NOW

    if request.param == "memory":
        yield MemoryRepository(clock=clock)
    else:
        with SQLiteRepository(tmp_path / "echo.sqlite3", clock=clock) as repository:
            yield repository


def assert_decoded_echo_rejected(pipeline, events, secret, stage):
    loaded = pipeline.store.get_run(pipeline.run.run_id)
    assert loaded is not None
    for run in (
        pipeline.run.model_dump(),
        loaded.model_dump(),
        *(event["result"] for event in events if event["event"] == "result"),
    ):
        for item in run["items"]:
            assert secret not in item["ranking_reason"]
            assert all(secret not in claim["reason"] for claim in item["claims"])
        assert secret not in (run["error"] or "")
    assert pipeline.run.status == loaded.status == events[-1]["status"] == "failed"
    assert events[-2]["stage"] == stage
    assert events[-2]["code"] == "provider_error"
    assert events[-2]["message"] == pipeline.run.error == loaded.error == "API response contained confidential data"
    assert not any(event["event"] == "result" for event in events)


@pytest.mark.parametrize("field", ["ranking_reason", "claims[].reason"])
@pytest.mark.parametrize("secret", [r"review\token", 'review"token', "review-token"])
def test_llm_rejects_decoded_secret_echo_in_decision_reasons(field, secret, echo_repository):
    credentials = CREDS.model_copy(update={"llm_api_key": SecretStr(secret)})

    def encode_content(output):
        # Also cover an ASCII key whose first character is written as a Unicode escape.
        return json.dumps(output).replace(secret, r"\u0072" + secret[1:])

    def handler(request):
        response = llm_decision_response(request, field, encode_content=encode_content)
        assert secret not in response.text
        return response

    echo_repository.upsert_articles([article("solar")])
    options = LIVE.model_copy(update={"backend": "llm"})
    session = ProviderSession(credentials, httpx.MockTransport(handler))
    try:
        pipeline = Pipeline(echo_repository, PROFILE, options, credentials, session)
        events = list(pipeline.stream())
    finally:
        session.close()

    assert_decoded_echo_rejected(pipeline, events, secret, "rank" if field == "ranking_reason" else "verifier")


@pytest.mark.parametrize("location", ["key", "value"])
def test_jev_rejects_decoded_secret_echo_in_nested_metadata(location, echo_repository):
    secret = CREDS.jev_api_key.get_secret_value()

    def handler(request):
        echo = request.headers["Authorization"]
        note = {echo: "metadata"} if location == "key" else {"metadata": echo}
        body = json.dumps({"answers": {"decision": {"score": 3, "notes": [note]}}})
        body = body.replace(secret, r"\u006f" + secret[1:])
        assert secret not in body
        return httpx.Response(200, text=body)

    echo_repository.upsert_articles([article("solar")])
    options = OPTIONS.model_copy(update={"backend": "jev", "verify": False})
    session = ProviderSession(CREDS, httpx.MockTransport(handler))
    try:
        pipeline = Pipeline(echo_repository, PROFILE, options, CREDS, session)
        events = list(pipeline.stream())
    finally:
        session.close()

    assert_decoded_echo_rejected(pipeline, events, secret, "rank")


@pytest.mark.parametrize("echo", ["offline-jev-token", CREDS.llm_base_url, "/private-llm-path"])
def test_jev_rejects_confidential_text_before_trying_to_parse_response(echo):
    session = ProviderSession(CREDS, httpx.MockTransport(lambda _: httpx.Response(200, text=f"Invalid JSON {echo}")))
    try:
        with pytest.raises(ProviderError, match="^API response contained confidential data$"):
            session.jev("probe", {}, {})
    finally:
        session.close()


@pytest.mark.parametrize("path", ["/", "/v1"])
def test_common_llm_endpoint_paths_do_not_reject_harmless_provider_text(path):
    credentials = CREDS.model_copy(update={"llm_base_url": f"https://provider.example{path}"})
    answer = {"score": 3, "note": "Examples use / and /v1 for common API paths."}
    session = ProviderSession(
        credentials, httpx.MockTransport(lambda _: httpx.Response(200, json={"answers": {"decision": answer}})),
    )
    try:
        assert session.jev("probe", {}, {}) == answer
    finally:
        session.close()


def test_failed_run_rag_does_not_return_writer_draft():
    def handler(request):
        if "ClaimOutput" in request.content.decode():
            return httpx.Response(400)
        return llm_response(request, draft=DRAFT)

    session = ProviderSession(CREDS, httpx.MockTransport(handler))
    try:
        run = run_rag([article("solar")], PROFILE, LIVE, credentials=CREDS, session=session)
    finally:
        session.close()

    assert run.status == "failed"
    assert run.items and run.items[0].summary == ""
    assert DRAFT not in run.model_dump_json()
    assert not run.decisions


@pytest.mark.parametrize("use_repository", [True, False])
def test_unsafe_web_url_is_dropped_with_warning(use_repository):
    bad = article("bad", url="https://example.test/private path")
    good = article("good")
    source = MemoryRepository([bad, good], clock=lambda: NOW) if use_repository else [bad, good]
    pipeline = Pipeline(source, PROFILE, OPTIONS, Credentials())
    events = list(pipeline.stream())

    assert events[-1]["status"] == "completed"
    assert [item.url for item in pipeline.run.items] == [good.url]
    assert any(e["event"] == "warning" and "URL" in e["message"] for e in events)
    assert bad.url not in json.dumps(events)
    assert pipeline.session.client.is_closed


@pytest.mark.parametrize("terminal", ["completed", "cancelled"])
def test_throwing_terminal_save_cleans_up_without_retry(terminal, monkeypatch):
    pipeline = Pipeline([article("solar")], PROFILE, OPTIONS, Credentials())
    saves = []
    original_save = pipeline.store.save_run

    def save(run):
        saves.append(run.status)
        if len(saves) == 2:
            raise ValueError(DRAFT)
        original_save(run)

    monkeypatch.setattr(pipeline.store, "save_run", save)
    events = pipeline.stream()
    if terminal == "cancelled":
        next(events)
        events.close()
    else:
        emitted = list(events)
        assert [e["event"] for e in emitted[-2:]] == ["error", "done"]
        assert not any(e["event"] == "result" for e in emitted)
        assert DRAFT not in json.dumps(emitted)
        assert emitted[-1]["status"] == "failed"
    assert saves == ["running", terminal]
    assert pipeline.run.status == "failed"
    assert pipeline.run.error and DRAFT not in pipeline.run.error
    assert pipeline.session.client.is_closed
    assert pipeline.store.get_run(pipeline.run.run_id).status == "running"


@pytest.mark.parametrize("phase", ["start", "writer"])
def test_non_provider_failures_use_the_same_constant_for_all_stream_paths(phase, monkeypatch):
    pipeline = Pipeline([article("solar")], PROFILE, OPTIONS, Credentials())
    original_save = pipeline.store.save_run
    saves = []

    def fail(_):
        raise ValueError(DRAFT)

    def save(run):
        saves.append(run.status)
        if phase == "start":
            fail(run)
        original_save(run)

    monkeypatch.setattr(pipeline.store, "save_run", save)
    if phase == "writer":
        monkeypatch.setattr(pipeline, "writer", fail)
    events = list(pipeline.stream())
    assert [event["event"] for event in events[-2:]] == ["error", "done"]
    assert events[-2]["code"] == "pipeline_error"
    assert events[-2]["message"] == pipeline.run.error == "Unexpected pipeline error; inspect local test diagnostics"
    assert events[-1]["status"] == "failed"
    assert pipeline.session.client.is_closed
    assert saves == (["running"] if phase == "start" else ["running", "failed"])


def test_fill_reads_evidence_from_the_selected_duplicate_representative(monkeypatch):
    lead = "The solar workshop will run in the civic center at the end of October."
    old_fact = "Seats for the upcoming workshop are still available to all residents."
    new_fact = "Seats for the upcoming workshop are no longer available to residents."
    old = article("a-old", "Solar workshop", f"{lead} {old_fact}", days_ago=2)
    new = article("z-new", "Solar workshop", f"{lead} {new_fact}")
    profile = Profile(id="cars", name="Reader", interests=["cars"], description="solar workshop")
    search = CorpusIndex.search

    def oldest_first(index, *args, **kwargs):
        return sorted(search(index, *args, **kwargs), key=lambda row: row["article_id"])

    monkeypatch.setattr(CorpusIndex, "search", oldest_first)
    run = Pipeline([old, new], profile, OPTIONS, Credentials()).execute()

    assert run.metrics["duplicate_count"] == 1
    (item,) = run.items
    assert item.match_tier == "filter_fill"
    assert item.url == new.url and item.published_at == new.published_at
    assert item.article_ids == [new.id, old.id]
    assert new_fact in item.summary and old_fact not in item.summary
    assert {e.article_id for claim in item.claims for e in claim.evidence} == {new.id}


def test_description_hits_cannot_starve_keyword_candidates():
    description = "tomatoes basil gardening seedlings soil mulch peppers potatoes compost oregano irrigation rosemary"
    profile = Profile(id="cars", name="Reader", interests=["cars"], description=description)
    corpus = [
        article(f"garden-{i:02}", description, f"Gardeners grew {description} in plot {i}.")
        for i in range(55)
    ]
    corpus.extend(article(f"cook-{i:02}", "Cooking", f"The chef prepared pastry from a family recipe number {i}.")
                  for i in range(100))
    corpus.append(article("cars", "Cars", "Cars use electronic controls for stability on curved roads."))
    options = OPTIONS.model_copy(update={"top_k": 1, "deduplicate": False})
    shortlist = CorpusIndex(corpus).search(expanded_query(profile), options.candidate_k)
    assert not any(row["article_id"] == "cars" for row in shortlist)
    run = Pipeline(corpus, profile, options, Credentials()).execute()

    (item,) = run.items
    assert item.article_ids == ["cars"]
    assert item.match_tier == "in_profile"
    assert run.metrics["candidates"] == options.candidate_k


@pytest.mark.parametrize(("candidate_k", "top_k", "group_count", "copies"), [(2, 2, 1, 2), (50, 20, 17, 3)])
def test_keyword_candidates_refill_shortlist_after_deduplication(candidate_k, top_k, group_count, copies, monkeypatch):
    solar_reports = [
        article(
            f"solar-{group:02}-{copy}", f"Solar {group} solar report",
            f"Solar project{group} released data{group} about system{group} for town{group} after solar change{group}.",
        )
        for group in range(group_count)
        for copy in range(copies)
    ]
    remaining = article("remaining-solar", "Energy forecast", "Analysts say solar generation will rise this year.")
    unrelated = article("cooking", "Cooking news", "Chefs are testing a new family recipe for the autumn festival.")
    corpus = [*solar_reports, remaining, unrelated]
    shortlist = CorpusIndex(corpus).search(PROFILE.query, candidate_k)
    assert len(shortlist) == candidate_k
    assert all(row["article_id"].startswith("solar-") for row in shortlist)
    options = OPTIONS.model_copy(update={"top_k": top_k, "candidate_k": candidate_k})
    pipeline = Pipeline(corpus, PROFILE, options, Credentials())
    original_rank = pipeline.engine.rank
    original_compare = pipeline.engine.same_event
    rank_sizes = []
    comparisons = []

    def rank(profile, articles, scores):
        rank_sizes.append(len(articles))
        return original_rank(profile, articles, scores)

    def compare(first, second):
        comparisons.append((first.id, second.id))
        return original_compare(first, second)

    monkeypatch.setattr(pipeline.engine, "rank", rank)
    monkeypatch.setattr(pipeline.engine, "same_event", compare)
    run = pipeline.execute()

    assert run.status == "completed"
    assert len([item for item in run.items if item.match_tier == "in_profile"]) == group_count + 1
    assert run.items[group_count].article_ids == [remaining.id]
    assert run.items[group_count].matched_keywords == ["solar"]
    assert [item.article_ids for item in run.items[group_count + 1:]] == ([[unrelated.id]] if top_k > 2 else [])
    assert len(rank_sizes) == 1 and rank_sizes[0] <= candidate_k
    assert len(comparisons) <= 80


@pytest.mark.parametrize("decompose_exclusion", [False, True])
def test_unicode_exclusions_apply_to_hits_fill_and_archive(decompose_exclusion):
    nfc = "trí tuệ nhân tạo"
    nfd = unicodedata.normalize("NFD", nfc)
    exclusion, reference = (nfd, nfc) if decompose_exclusion else (nfc, nfd)
    profile = PROFILE.model_copy(update={"excluded_topics": [exclusion]})
    corpus = [
        article("eligible"),
        article("hit", content=f"{LEAD} The article mentions {reference}."),
        article("fill", "Research notes", f"Researchers published a report about {reference}."),
        article("archive", content=f"The original solar microgrid used {reference}.", days_ago=14),
    ]
    options = OPTIONS.model_copy(update={"deduplicate": False})
    run = Pipeline(corpus, profile, options, Credentials()).execute()

    assert [item.article_ids for item in run.items] == [["eligible"]]
    assert run.metrics["archive_articles"] == 0
    assert run.items[0].background == []


@pytest.mark.parametrize(
    ("interest", "title", "expected"),
    [("<b>solar</b>", "<b>solar</b>", ["b solar b"]),
     ("llm", "Model railway", []),
     ("NODE.JS", "Node.js release", ["node.js"])],
)
def test_matched_keywords_are_plain_and_require_all_tokens(interest, title, expected):
    profile = PROFILE.model_copy(update={"interests": [interest]})
    run = Pipeline([article("topic", title)], profile, OPTIONS, Credentials()).execute()

    (item,) = run.items
    assert item.matched_keywords == expected
    assert item.match_tier == ("in_profile" if expected else "filter_fill")


def test_interest_expansion_keeps_first_spelling_without_equivalent_duplicates():
    profile = PROFILE.model_copy(update={"interests": ["LLM", "large language model!", "llm"]})
    assert expanded_interests(profile)[:2] == ["LLM", "large language model"]
    assert expanded_interests(profile).count("LLM") == 1
