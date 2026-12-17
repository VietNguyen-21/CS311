import json
import socket
from datetime import UTC, datetime
from threading import Event

import httpx
import pytest

from veribrief.core.models import Article, Claim, DigestItem, Evidence
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.rag.pipeline import Pipeline
from veribrief.services import BriefRequest, UploadPart, Workbench, WorkbenchError
from veribrief.storage.memory import MemoryRepository

NOW = datetime(2026, 12, 15, 8, tzinfo=UTC)
STORY = "RAG evaluation measures whether output is grounded in a source. The benchmark tests citations."


def request_with(*inputs, options=None):
    return BriefRequest.model_validate(
        {
            "profile": {"interests": ["RAG evaluation"]},
            "inputs": list(inputs or ({"origin_type": "paste", "text": STORY},)),
            "options": options or {},
        }
    )


def workbench(**kwargs):
    return Workbench(clock=lambda: NOW, **kwargs)


def decode(frame):
    ident, event, data, blank = frame.splitlines()
    assert blank == ""
    payload = json.loads(data.removeprefix("data: "))
    assert ident == f"id: {payload['seq']}"
    assert frame.endswith("\n\n")
    return event.removeprefix("event: "), payload


def test_sse_local_projection_and_citations(monkeypatch):
    def env_credentials():
        pytest.fail("The service read environment credentials")

    monkeypatch.setattr("veribrief.core.config.Credentials.from_env", env_credentials)
    frames = list(workbench().stream_brief(request_with(options={"language": "vi"}), {}))
    events = [decode(frame) for frame in frames]
    assert [payload["seq"] for _, payload in events] == list(range(len(events)))
    assert {payload["ts"] for _, payload in events} == {"2026-12-15T08:00:00Z"}
    assert len({payload["run_id"] for _, payload in events}) == 1
    assert events[0][0] == "node_started"
    assert events[1][0] == "node_finished"
    assert events[0][1]["node"] == events[1][1]["node"] == "ingest"
    started = next(payload for event, payload in events if event == "run_started")
    assert started["run_mode"] == started["backend"] == "local"
    assert started["input_articles"] == 1
    assert started["nodes"][0] == "ingest"
    assert any(p.get("code") == "translation_requires_byok" for _, p in events)
    result = next(payload for event, payload in events if event == "result")
    (item,) = result["items"]
    assert item["matched_keywords"] == ["rag"]
    assert item["matched_clusters"] == ["rag"]
    assert item["summary"]
    assert item["claims"] and all(claim["published"] for claim in item["claims"])
    sources = {source["article_id"]: source for source in result["sources"]}
    for claim in item["claims"]:
        for evidence in claim["evidence"]:
            source = sources[evidence["article_id"]]
            sentence = source["source_sentences"][evidence["sentence_id"]]
            assert sentence == {"sentence_id": evidence["sentence_id"], "text": evidence["quote"]}
            assert evidence["url"] == source["url"]
    assert all('"initial_claims"' not in frame and '"decisions"' not in frame for frame in frames)
    assert events[-1][0] == "done"
    assert events[-1][1]["status"] == "completed"


@pytest.mark.parametrize("extra", [{"verify": True}, {"as_of": None}, {"dataset": "live"}])
def test_dev_overrides_are_rejected_before_stream(extra):
    with pytest.raises(WorkbenchError) as exc:
        workbench().stream_brief(request_with(options=extra), {})
    assert (exc.value.code, exc.value.status) == ("option_not_allowed", 400)


def test_dev_unverified_result_keeps_claims_and_empty_summary():
    events = [
        decode(frame)
        for frame in workbench(dev_mode=True).stream_brief(request_with(options={"verify": False}), {})
    ]
    (item,) = next(payload["items"] for name, payload in events if name == "result")
    assert item["status"] == "unverified"
    assert (item["summary"], item["translation"]) == ("", "")
    assert item["claims"] and all(not claim["published"] for claim in item["claims"])


@pytest.mark.parametrize(
    ("filename", "mime", "data", "code", "status"),
    [
        ("note.txt", "application/octet-stream", b"sample", "unsupported_media_type", 415),
        ("note.html", "text/plain", b"sample", "unsupported_media_type", 415),
        ("note.txt", "text/plain", b"\xff", "invalid_encoding", 422),
        ("note.txt", "text/plain", b" " * 1_000_001, "payload_too_large", 413),
    ],
)
def test_upload_metadata_and_encoding(filename, mime, data, code, status):
    request = request_with({"origin_type": "upload", "file_field": "note"})
    with pytest.raises(WorkbenchError) as exc:
        workbench().stream_brief(request, {}, [UploadPart("note", filename, mime, data)])
    assert (exc.value.code, exc.value.status) == (code, status)


@pytest.mark.parametrize("ip", ["10.0.0.5", "169.254.169.254", "::ffff:127.0.0.1"])
def test_deployed_byok_rejects_non_public_addresses(monkeypatch, ip):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a: [(None, None, None, None, (ip, 443))])
    with pytest.raises(WorkbenchError) as exc:
        workbench(deployed=True).credentials_from_headers(
            {"x-llm-api-key": "private-key-123-synthetic", "x-llm-base-url": "https://example.test/private-path"}
        )
    assert (exc.value.code, exc.value.status) == ("invalid_llm_endpoint", 400)
    assert "private" not in str(exc.value)


@pytest.mark.parametrize(
    "headers",
    [
        {"X-LLM-Base-URL": "https://example.test"},
        {"X-LLM-Model": "test"},
        {"X-LLM-Api-Key": ""},
        {"X-LLM-Api-Key": "secret\nkey"},
        {"X-LLM-Api-Key": "a" * 513},
        {"X-LLM-Api-Key": "synthetic-secret-key", "X-LLM-Model": "bad model"},
        {"X-LLM-Api-Key": "synthetic-secret-key", "X-LLM-Base-URL": "https://example.test:a/v1"},
        {"X-LLM-Api-Key": "synthetic-secret-key", "X-LLM-Base-URL": "https://@example.test/v1"},
    ],
)
def test_byok_headers_are_validated(headers):
    with pytest.raises(WorkbenchError):
        workbench().credentials_from_headers(headers)


def test_llm_crawl_without_key_never_opens_fetcher():
    wb = workbench(fetcher_factory=lambda: pytest.fail("Opened a fetcher without a key"))
    request = request_with({"origin_type": "web", "urls": ["https://example.test"], "crawl": "llm"})
    with pytest.raises(WorkbenchError, match="LLM Crawl") as exc:
        wb.stream_brief(request, {})
    assert (exc.value.code, exc.value.status) == ("byok_required", 400)


def test_llm_crawl_grounds_sentences_and_uses_fetched_identity(monkeypatch):
    def fetch(http_request):
        if http_request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, text=STORY, headers={"Content-Type": "text/plain"})

    def complete(http_request):
        prompt = json.loads(http_request.content)["messages"][1]["content"]
        assert STORY in prompt
        content = (
            "RAG evaluation measures whether output is grounded in a source. A made-up claim is discarded."
        )
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps({"title": "Evaluation", "content": content})}}]
            },
        )

    def load_only(self):
        self.load({"run_id": self.run.run_id, "needs_revision": False})
        (article,) = self.current
        assert article.url == "https://example.test/"
        assert article.origin_type == "web"
        assert article.content == STORY.split(". ")[0] + "."
        yield {"event": "run_started"}
        self.run.status = "completed"

    monkeypatch.setattr(Pipeline, "stream", load_only)
    wb = workbench(
        fetcher_factory=lambda: SafeFetcher(
            resolver=lambda host: ["93.184.216.34"], transport=httpx.MockTransport(fetch)
        ),
        provider_transport=httpx.MockTransport(complete),
    )
    request = request_with({"origin_type": "web", "urls": ["https://example.test"], "crawl": "llm"})
    frames = "".join(wb.stream_brief(request, {"x-llm-api-key": "request-secret-synthetic"}))
    assert '"input_articles":1' in frames
    assert '"status":"completed"' in frames
    assert "request-secret" not in frames


def test_llm_crawl_drops_page_without_grounded_sentences():
    def fetch(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, text=STORY, headers={"Content-Type": "text/plain"})

    def complete(request):
        content = json.dumps({"title": "Evaluation", "content": "This sentence was made up by the model."})
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    wb = workbench(
        fetcher_factory=lambda: SafeFetcher(
            resolver=lambda host: ["93.184.216.34"], transport=httpx.MockTransport(fetch)
        ),
        provider_transport=httpx.MockTransport(complete),
    )
    request = request_with({"origin_type": "web", "urls": ["https://example.test"], "crawl": "llm"})
    events = [decode(frame) for frame in wb.stream_brief(request, {"X-LLM-Api-Key": "example-key-synthetic"})]
    assert any(p.get("code") == "llm_crawl_unverifiable" for _, p in events)
    assert events[-2][1]["error"]["code"] == "no_articles"
    assert "result" not in [name for name, _ in events]


def test_rate_limited_llm_crawl_emits_and_persists_failed_ingest_trace():
    key = "mock-confidential-crawl-key"
    upstream_only = "upstream-crawl-failure-details"
    retry_after = "Wed, 21 Oct 2099 07:28:00 GMT"

    def fetch(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, text=STORY, headers={"Content-Type": "text/plain"})

    def complete(request):
        assert request.headers["Authorization"] == f"Bearer {key}"
        return httpx.Response(
            429, text=f"{key} {upstream_only}", headers={"Retry-After": retry_after, "X-Echo": key},
        )

    wb = workbench(
        fetcher_factory=lambda: SafeFetcher(
            resolver=lambda host: ["93.184.216.34"], transport=httpx.MockTransport(fetch)
        ),
        provider_transport=httpx.MockTransport(complete),
    )
    request = request_with({"origin_type": "web", "urls": ["https://example.test"], "crawl": "llm"})
    frames = list(wb.stream_brief(request, {"X-LLM-Api-Key": key}))
    events = [decode(frame) for frame in frames]
    assert [name for name, _ in events] == ["node_started", "node_finished", "error", "done"]
    started, finished, error, done = [payload for _, payload in events]
    assert started["node"] == finished["node"] == error["error"]["stage"] == "ingest"
    assert finished["status"] == done["status"] == "failed"
    assert finished["code"] == error["error"]["code"] == "provider_error"
    assert finished["error_kind"] == error["error"]["error_kind"] == "rate_limit"
    snapshot = wb.repository.get_run(started["run_id"])
    assert snapshot is not None and snapshot.status == "failed"
    (trace,) = snapshot.trace
    assert (trace.stage, trace.status, trace.code, trace.error_kind) == ("ingest", "failed", "provider_error", "rate_limit")
    assert trace.message == finished["message"] and trace.duration_ms == finished["duration_ms"]
    for secret in (key, upstream_only, retry_after):
        assert secret not in "".join(frames) and secret not in snapshot.model_dump_json()


def test_provider_failure_keeps_key_and_full_endpoint_out_of_frames_and_storage():
    key = "mock-confidential-llm-key"
    endpoint = "https://example.test/mock-confidential-path"

    def complete(request):
        assert request.headers["Authorization"] == f"Bearer {key}"
        assert str(request.url).startswith(endpoint)
        return httpx.Response(400, json={"error": f"{key} {endpoint}"})

    wb = workbench(provider_transport=httpx.MockTransport(complete))
    frames = list(wb.stream_brief(request_with(), {"X-LLM-Api-Key": key, "x-llm-base-url": endpoint}))
    events = [decode(frame) for frame in frames]
    assert next(p for name, p in events if name == "run_started")["run_mode"] == "byok"
    assert events[-2][1]["error"]["code"] == "provider_error"
    assert all(key not in frame and endpoint not in frame for frame in frames)
    snapshot = wb.repository.get_run(events[0][1]["run_id"])
    assert snapshot.llm_provider_host == "example.test"
    assert key not in snapshot.model_dump_json() and endpoint not in snapshot.model_dump_json()


def test_contradicted_claims_draft_removal_and_expired_history(monkeypatch):
    def complete(self):
        self.load({"run_id": self.run.run_id, "needs_revision": False})
        (article,) = self.current
        quote = STORY.split(". ")[0] + "."
        evidence = Evidence(article_id=article.id, url=article.url, sentence_id=0, quote=quote)
        supported = Claim(id="supported", text=quote, verdict="supported", evidence=[evidence])
        contradicted = Claim(
            id="contradicted", text="It ignores grounding.", verdict="contradicted", evidence=[evidence]
        )
        draft = Claim(id="draft", text="Writer draft should be discarded.")
        self.run.items = [
            DigestItem(
                id="item_test",
                title=article.title,
                article_ids=[article.id],
                url=article.url,
                source=article.source,
                published_at=article.published_at,
                content_kind=article.content_kind,
                rank_score=1,
                ranking_reason="Profile match",
            summary=draft.text,
            translation="Unverified draft translation",
                initial_claims=[draft],
                claims=[supported, draft],
                contradicted_claims=[contradicted],
                status="source_checked",
            )
        ]
        self.run.status = "completed"
        self.run.decisions = [{"text": "Private diagnostics"}]
        yield {"event": "run_started"}

    monkeypatch.setattr(Pipeline, "stream", complete)
    wb = workbench()
    frames = list(wb.stream_brief(request_with(), {}))
    result = next(payload for event, payload in map(decode, frames) if event == "result")
    (item,) = result["items"]
    (supported,) = item["claims"]
    (contradicted,) = item["contradicted_claims"]
    assert item["summary"] == supported["text"]
    assert supported["published"] is True and contradicted["published"] is False
    quote = result["sources"][0]["source_sentences"][0]["text"]
    assert quote == supported["evidence"][0]["quote"] == contradicted["evidence"][0]["quote"]
    assert "Writer draft" not in "".join(frames)
    assert "Private diagnostics" not in "".join(frames)
    saved = wb.repository.get_run(result["run_id"])
    assert saved.items[0].summary == item["summary"]
    assert saved.items[0].translation == item["translation"] == ""
    assert [c.model_dump(mode="json") for c in saved.items[0].claims] == [
        {k: v for k, v in supported.items() if k != "published"}
    ]
    history = wb.brief_result(saved)
    assert history.sources[0].source_expired
    assert history.sources[0].source_sentences == []
    assert history.items[0].claims[0].evidence[0].quote == quote


@pytest.mark.parametrize("timeout", [False, True])
def test_bridge_pings_then_cancels_and_closes_worker(monkeypatch, timeout):
    closed = Event()
    worker = []

    class Transport(httpx.MockTransport):
        def close(self):
            closed.set()

    def delayed(self):
        from threading import current_thread

        worker.append(current_thread())
        with_stream = original(self)
        try:
            yield next(with_stream)
            closed.wait(0.12)
            yield next(with_stream)
        finally:
            with_stream.close()

    original = Pipeline.stream
    monkeypatch.setattr(Pipeline, "stream", delayed)
    repository = MemoryRepository()
    wb = workbench(
        repository=repository,
        provider_transport=Transport(lambda request: pytest.fail("Unexpected provider call")),
        run_timeout_s=0.07 if timeout else 3,
        keepalive_s=0.01,
    )
    stream = wb.stream_brief(request_with(), {})
    run_id = decode(next(stream))[1]["run_id"]
    for frame in stream:
        if frame == ": ping\n\n" and worker:
            break
    else:
        pytest.fail("No ping during worker silence")
    if timeout:
        events = [decode(frame) for frame in stream if frame != ": ping\n\n"]
        assert [name for name, _ in events[-2:]] == ["error", "done"]
        assert events[-2][1]["error"]["code"] == "timeout"
        assert events[-1][1]["status"] == "failed"
    else:
        stream.close()
    assert repository.get_run(run_id).status == "cancelled"
    assert closed.is_set()
    assert not worker[0].is_alive()


def test_stored_sources_filter_and_request_isolation():
    stored = Article(
        id="a_stored",
        url="https://example.test/stored",
        title="RAG evaluation",
        content=STORY,
        source="example.test",
        source_id="excluded",
        published_at=NOW,
    )
    wb = workbench(repository=MemoryRepository([stored]))
    req = request_with()
    req.profile.filters.source_ids.append("allowed")
    frames = [decode(frame) for frame in wb.stream_brief(req, {})]
    sources = next(p["sources"] for name, p in frames if name == "result")
    assert [source["origin_type"] for source in sources] == ["paste"]
    assert [article.id for article in wb.repository.articles()] == ["a_stored"]
