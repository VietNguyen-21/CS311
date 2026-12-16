import json
from datetime import UTC, datetime, timedelta

from veribrief import Article, Credentials, Profile, RunOptions, run_rag
from veribrief.core.models import ProfileFilters, public_run
from veribrief.rag.pipeline import NODE_NAMES, Pipeline
from veribrief.rag.retrieval import allowed_for_profile, expanded_interests
from veribrief.storage._common import public_snapshot

AS_OF = datetime(2026, 10, 14, tzinfo=UTC)
LEAD = "The Orion team deployed 120 solar panels at the new microgrid."
FOLLOW_UP = "The microgrid stores excess solar power in a battery bank."
WRONG_NUMBER = "The Orion team deployed 240 solar panels at the new microgrid."


def make_article(article_id: str, title: str, content: str, *, days_ago: int = 1, **updates) -> Article:
    data = {
        "id": article_id,
        "title": title,
        "content": content,
        "source": "Example News",
        "url": f"https://example.com/{article_id}",
        "published_at": AS_OF - timedelta(days=days_ago),
    }
    return Article.model_validate(data | updates)


PROFILE = Profile(id="energy", name="Energy reader", interests=["solar microgrid"])


def counting_saves(pipeline: Pipeline) -> list[str]:
    saved: list[str] = []
    original = pipeline.store.save_run

    def save(run):
        saved.append(run.status)
        original(run)

    pipeline.store.save_run = save  # type: ignore[method-assign]
    return saved


def test_stream_event_sequence_result_sanitized_and_save_counts():
    corpus = [make_article("orion", "Orion solar microgrid", f"{LEAD} {FOLLOW_UP}")]
    options = RunOptions(dataset="live", mode="demo", backend="local", as_of=AS_OF)
    pipeline = Pipeline(corpus, PROFILE, options, Credentials())
    saves = counting_saves(pipeline)

    events = list(pipeline.stream())

    names = [event["event"] for event in events]
    assert names[0] == "run_started"
    assert names[-1] == "done"
    assert events[-1]["status"] == "completed"
    assert [event["seq"] for event in events] == list(range(len(events)))
    assert all(event["run_id"] == pipeline.run.run_id for event in events)
    started = [event["node"] for event in events if event["event"] == "node_started"]
    finished = [event for event in events if event["event"] == "node_finished"]
    assert started == list(NODE_NAMES[:-2]) + ["finalize"]
    assert [event["node"] for event in finished] == started
    assert all(event["duration_ms"] >= 0 for event in finished)
    assert next(e for e in finished if e["node"] == "load")["round"] is None
    assert next(e for e in finished if e["node"] == "verifier")["round"] == 0
    assert any(event["event"] == "warning" for event in events)
    assert saves == ["running", "completed"]

    results = [event for event in events if event["event"] == "result"]
    assert len(results) == 1
    payload = json.dumps(results[0])
    assert "initial_claims" not in payload
    assert '"decisions"' not in payload
    item = results[0]["run"]["items"][0]
    assert item["summary"] == f"{LEAD} {FOLLOW_UP}"
    assert [claim["text"] for claim in item["claims"]] == [LEAD, FOLLOW_UP]

    executed = Pipeline(corpus, PROFILE, options, Credentials())
    executed_saves = counting_saves(executed)
    assert executed.execute().status == "completed"
    assert executed_saves == ["running", "completed"]


def test_closing_stream_after_first_node_finished_cancels_without_further_nodes():
    corpus = [make_article("orion", "Orion solar microgrid", f"{LEAD} {FOLLOW_UP}")]
    pipeline = Pipeline(
        corpus,
        PROFILE,
        RunOptions(dataset="live", mode="demo", backend="local", as_of=AS_OF),
        Credentials(),
    )
    saves = counting_saves(pipeline)
    events = pipeline.stream()
    for event in events:
        if event["event"] == "node_finished":
            break
    events.close()

    assert pipeline.run.status == "cancelled"
    assert saves == ["running", "cancelled"]
    assert [trace.stage for trace in pipeline.run.trace] == ["load"]


def test_public_snapshot_equals_public_run_for_valid_run():
    corpus = [make_article("orion", "Orion solar microgrid", f"{LEAD} {FOLLOW_UP}")]
    result = run_rag(
        corpus,
        PROFILE,
        RunOptions(dataset="live", mode="demo", backend="local", as_of=AS_OF),
    )

    assert result.status == "completed"
    assert public_snapshot(result) == public_run(result)


def test_contradicted_claims_copied_before_editor_drops_them(monkeypatch):
    monkeypatch.setattr(
        "veribrief.rag.pipeline.extractive_sentences",
        lambda *_: [(0, LEAD), (1, WRONG_NUMBER)],
    )
    corpus = [make_article("orion", "Orion solar microgrid", f"{LEAD} {FOLLOW_UP}")]
    result = run_rag(corpus, PROFILE, RunOptions(mode="demo", as_of=AS_OF))

    (item,) = result.items
    assert [claim.text for claim in item.contradicted_claims] == [WRONG_NUMBER]
    assert item.contradicted_claims[0].verdict == "contradicted"
    assert item.summary == LEAD
    assert WRONG_NUMBER not in item.summary
    assert result.metrics["contradicted_claims"] == 1
    assert result.metrics["contradicted_claims"] == sum(
        len(i.contradicted_claims) for i in result.items
    )


def test_verify_false_keeps_claims_unpublished_with_empty_summary():
    corpus = [make_article("orion", "Orion solar microgrid", f"{LEAD} {FOLLOW_UP}")]
    result = run_rag(
        corpus, PROFILE, RunOptions(mode="demo", verify=False, as_of=AS_OF)
    )

    (item,) = result.items
    assert item.status == "unverified"
    assert item.summary == ""
    assert [claim.text for claim in item.claims] == [LEAD, FOLLOW_UP]
    assert item.contradicted_claims == []


def test_interest_expansion_matched_keywords_and_filter_fill():
    corpus = [
        make_article(
            "llm-eval",
            "Large language model evaluation",
            "Large language model evaluation improves reasoning tasks for researchers.",
            days_ago=2,
        ),
        make_article(
            "b-garden",
            "Garden notes",
            "Tomato seedlings grow slowly in shaded garden beds during spring rain.",
            days_ago=1,
        ),
        make_article(
            "a-cooking",
            "Weekend cooking",
            "Fresh pasta recipes with basil and ripe tomatoes suit a quick family supper.",
            days_ago=1,
        ),
        make_article(
            "c-sports",
            "Match report",
            "The home team scored twice in the second half to win the regional final.",
            days_ago=3,
        ),
    ]
    profile = Profile(id="ai", name="AI reader", interests=["LLM"])
    assert expanded_interests(profile) == ["LLM", "large language model"]
    result = run_rag(
        corpus,
        profile,
        RunOptions(dataset="live", mode="demo", backend="local", top_k=4, as_of=AS_OF),
    )

    assert result.status == "completed", result.error
    assert [item.article_ids for item in result.items] == [
        ["llm-eval"],
        ["a-cooking"],
        ["b-garden"],
        ["c-sports"],
    ]
    assert [item.match_tier for item in result.items] == [
        "in_profile",
        "filter_fill",
        "filter_fill",
        "filter_fill",
    ]
    assert result.items[0].matched_keywords == ["large language model"]
    assert all(item.matched_keywords == [] for item in result.items[1:])


def test_profile_filters():
    article = make_article(
        "stored",
        "Solar microgrid",
        f"{LEAD} {FOLLOW_UP}",
        source_id="s1",
        language="en",
    )

    def profile_with(**filters) -> Profile:
        return PROFILE.model_copy(update={"filters": ProfileFilters(**filters)})

    assert not allowed_for_profile(article, profile_with(source_ids=["s2"]))
    assert allowed_for_profile(article, profile_with(source_ids=["s2"]), supplied=True)
    assert allowed_for_profile(article, profile_with(source_ids=["s1"]))
    paste = article.model_copy(
        update={"origin_type": "paste", "url": "veribrief://paste/a_stored"}
    )
    assert allowed_for_profile(paste, profile_with(source_ids=["s2"]))
    assert not allowed_for_profile(article, profile_with(content_kinds=["abstract"]))
    assert allowed_for_profile(article, profile_with(content_kinds=["full_text"]))
    assert not allowed_for_profile(article, profile_with(languages=["vi"]))
    untagged = article.model_copy(update={"language": None})
    assert allowed_for_profile(untagged, profile_with(languages=["vi"]))


def test_stream_error_redacts_base_url_and_keys(monkeypatch):
    cfg = Credentials(
        llm_api_key="llm-secret-value",
        llm_base_url="https://hidden.example.org/v1",
        jev_api_key="jev-secret-value",
    )
    corpus = [make_article("orion", "Orion solar microgrid", f"{LEAD} {FOLLOW_UP}")]
    pipeline = Pipeline(
        corpus,
        PROFILE,
        RunOptions(mode="demo", backend="local", as_of=AS_OF),
        cfg,
    )
    saves = counting_saves(pipeline)

    def boom(_state):
        raise RuntimeError(
            f"failed at {cfg.llm_base_url} with "
            f"{cfg.llm_api_key.get_secret_value()} {cfg.jev_api_key.get_secret_value()}"
        )

    monkeypatch.setattr(pipeline, "writer", boom)
    events = list(pipeline.stream())

    assert pipeline.run.status == "failed"
    assert saves == ["running", "failed"]
    assert cfg.llm_base_url not in pipeline.run.error
    assert "llm-secret-value" not in pipeline.run.error
    assert "jev-secret-value" not in pipeline.run.error
    assert "[REDACTED]" in pipeline.run.error
    serialized = json.dumps(events)
    for secret in (cfg.llm_base_url, "llm-secret-value", "jev-secret-value"):
        assert secret not in serialized
    assert not any(event["event"] == "result" for event in events)
    errors = [event for event in events if event["event"] == "error"]
    assert len(errors) == 1 and "[REDACTED]" in errors[0]["message"]
    assert events[-1]["event"] == "done" and events[-1]["status"] == "failed"


def test_paste_article_synthetic_url_end_to_end():
    article = make_article(
        "pasted",
        "Pasted solar note",
        f"{LEAD} {FOLLOW_UP}",
        url="veribrief://paste/a_pasted",
        origin_type="paste",
    )
    result = run_rag(
        [article],
        PROFILE,
        RunOptions(dataset="live", mode="demo", backend="local", as_of=AS_OF),
    )

    assert result.status == "completed", result.error
    (item,) = result.items
    assert item.url.startswith("veribrief://paste/")
    assert item.status == "source_checked"
    assert {e.url for claim in item.claims for e in claim.evidence} == {item.url}
