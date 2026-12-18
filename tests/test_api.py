"""API contract and security tests with offline transports and direct ASGI replays."""

import ast
import asyncio
import json
import logging
import socket
import sqlite3
import sys
import time
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from importlib.metadata import version
from pathlib import Path
from threading import Event
from threading import enumerate as threads

import httpx
import pytest

import veribrief.core.net as net
import veribrief.services as services
import veribrief.services.runtime as runtime
from veribrief.core.config import Credentials
from veribrief.ingestion.fetcher import FetchError, SafeFetcher
from veribrief.services import Workbench

API_ENTRY = Path(__file__).resolve().parents[1] / "api" / "index.py"
NOW = datetime(2026, 12, 15, 8, tzinfo=UTC)
STORY = "RAG evaluation measures whether output is grounded in a source. The benchmark tests citations."
LEAD = STORY.split(". ")[0] + "."
FAKE_KEY = "sk-test-" + "x" * 24
BASE_WITH_TOKEN = "https://llm.example/v1/tok_SECRET"
CONTRACT_NODES = [
    "ingest", "load", "retrieve", "deduplicate", "rank", "history",
    "writer", "claim_extractor", "verifier", "editor", "finalize",
]
_REAL_BRIEF_SESSION = services.brief_session


def install_fakes(monkeypatch, *, fetcher_factory=None, provider_transport=None):
    """Inject fetcher/provider fakes through the services runtime session."""
    kwargs = {"provider_transport": provider_transport, "clock": lambda: NOW}
    if fetcher_factory is not None:
        kwargs["fetcher_factory"] = fetcher_factory

    @contextmanager
    def fake_session(**session_options):
        with _REAL_BRIEF_SESSION(**(session_options | kwargs)) as workbench:
            yield workbench

    monkeypatch.setattr(services, "brief_session", fake_session)


def brief_payload(inputs=None, options=None, profile=None):
    return {
        "profile": profile or {"interests": ["RAG evaluation"]},
        "inputs": inputs or [{"origin_type": "paste", "text": STORY}],
        "options": options or {},
    }


def paste_payload(text=STORY, options=None):
    return brief_payload([{"origin_type": "paste", "text": text}], options)


def parse_sse(text):
    events = []
    for block in text.split("\n\n"):
        if not block.strip() or block.lstrip().startswith(":"):
            continue
        fields = dict(line.split(": ", 1) for line in block.splitlines())
        payload = json.loads(fields["data"])
        assert fields["id"] == str(payload["seq"])
        events.append((fields["event"], payload))
    return events


def assert_error(response, status, code):
    assert response.status_code == status
    assert response.headers["content-type"].startswith("application/json")
    assert not response.text.startswith("event:")
    body = response.json()
    assert set(body) == {"error"}
    error = body["error"]
    assert set(error) <= {"code", "message", "stage"}
    assert error["code"] == code
    assert isinstance(error["message"], str) and error["message"]
    return error


def assert_no_secrets(text, secrets=(FAKE_KEY, BASE_WITH_TOKEN, "tok_SECRET")):
    for secret in secrets:
        assert secret not in text


def assert_paired_nodes(events):
    node_frames = [(kind, data["node"], data["round"]) for kind, data in events
                   if kind in {"node_started", "node_finished"}]
    assert node_frames[:2] == [("node_started", "ingest", None), ("node_finished", "ingest", None)]
    assert all(round_no is None or type(round_no) is int for _, _, round_no in node_frames)
    for start, finish in zip(node_frames[::2], node_frames[1::2], strict=True):
        assert start[0] == "node_started" and finish[0] == "node_finished"
        assert start[1:] == finish[1:]
    return [(node, round_no) for _, node, round_no in node_frames[::2]]


def assert_happy_stream(response, *, run_mode="local", private=False):
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == ("no-store" if private else "no-cache")
    assert response.headers["connection"] == "keep-alive"
    assert response.headers["x-accel-buffering"] == "no"
    events = parse_sse(response.text)
    assert [payload["seq"] for _, payload in events] == list(range(len(events)))
    assert len({payload["run_id"] for _, payload in events}) == 1
    for _, payload in events:
        stamp = datetime.fromisoformat(payload["ts"].replace("Z", "+00:00"))
        assert stamp.tzinfo is not None
    nodes = assert_paired_nodes(events)
    first_verifier = CONTRACT_NODES.index("verifier")
    expected_nodes: list[tuple[str, int | None]] = [(node, None) for node in CONTRACT_NODES[:first_verifier]]
    expected_nodes.append(("verifier", 0))
    review_nodes = nodes[first_verifier:-1]
    for round_no in range(1, len(review_nodes) // 2 + 1):
        expected_nodes.extend([("editor", round_no), ("verifier", round_no)])
    expected_nodes.append(("finalize", None))
    assert nodes == expected_nodes, "Unexpected node/round sequence"

    kinds = [kind for kind, _ in events]
    node_pair = ["node_started", "node_finished"]
    assert kinds[:3] == [*node_pair, "run_started"]
    # A graph node may emit warnings as it runs.
    assert [kind for kind in kinds[3:-2] if kind != "warning"] == node_pair * (len(expected_nodes) - 1)
    assert kinds[-2:] == ["result", "done"]
    started = events[2][1]
    assert started["run_mode"] == run_mode
    assert started["nodes"] == CONTRACT_NODES
    assert started["input_articles"] == 1
    assert events[-1][1]["status"] == "completed"
    result = events[-2][1]
    assert result["status"] == "completed" and result["run_mode"] == run_mode
    assert "initial_claims" not in response.text and '"decisions"' not in response.text
    sources = {s["article_id"]: s for s in result["sources"]}
    for item in result["items"]:
        assert "initial_claims" not in item
        for claim in item["claims"] + item["contradicted_claims"]:
            for evidence in claim["evidence"]:
                source = sources[evidence["article_id"]]
                sentence = source["source_sentences"][evidence["sentence_id"]]
                assert sentence["sentence_id"] == evidence["sentence_id"]
                assert sentence["text"] == evidence["quote"]
                assert evidence["url"] == source["url"]
    return events, result, started


def fetcher_factory(handler):
    return lambda: SafeFetcher(  # noqa: E731 - factory shape expected by Workbench
        transport=httpx.MockTransport(handler), resolver=lambda host: ["8.8.8.8"]
    )


def llm_success_handler(seen):
    def handler(request):
        seen.append(request)
        inner = json.loads(json.loads(request.content)["messages"][1]["content"])
        schema, data = inner["output_schema"]["title"], inner["data"]
        if schema == "RankedOutput":
            out = {"scores": [{"article_id": a["id"], "score": 0.9, "reason": "Relevant"} for a in data["articles"]]}
        elif schema == "PairOutput":
            out = {"same_event": False, "reason": "Different event"}
        elif schema == "ClaimOutput":
            out = {"claims": [LEAD]}
        elif schema == "VerificationOutput":
            out = {"decisions": [
                {"claim_id": c["id"], "verdict": "supported", "confidence": 0.9, "reason": "Explicit",
                 "evidence": [{"article_id": data["sources"][0]["article_id"], "sentence_id": 0}]}
                for c in data["claims"]]}
        elif schema == "BatchOutput":
            out = {"items": [{"article_id": data["articles"][0]["article_id"], "summary": LEAD}]}
        elif schema == "BatchTranslationOutput":
            out = {"items": {item_id: {"translation": LEAD} for item_id in data["items"]}}
        else:
            out = {"summary": LEAD}
        return httpx.Response(200, json={
            "choices": [{"message": {"content": json.dumps(out)}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 20, "completion_tokens": 10},
        })

    return handler


def post_upload(client, inputs, files):
    return client.post(
        "/api/briefs/stream", data={"request": json.dumps(brief_payload(inputs))}, files=files
    )


def patch_public_dns(monkeypatch):
    monkeypatch.setattr(net, "resolve_public_host", lambda host: ["93.184.216.34"])


# 1. Stream happy paths -------------------------------------------------------


def test_paste_text_stream(client):
    _, result, _ = assert_happy_stream(client.post("/api/briefs/stream", json=paste_payload()))
    assert result["items"] and result["sources"][0]["origin_type"] == "paste"
    assert result["sources"][0]["source_sentences"][0]["text"] == LEAD


def test_happy_stream_rejects_missing_initial_verifier(client):
    response = client.post("/api/briefs/stream", json=paste_payload())
    events, _, _ = assert_happy_stream(response)
    mutated = [
        (kind, data) for kind, data in events if (data.get("node"), data.get("round")) != ("verifier", 0)
    ]
    assert len(mutated) == len(events) - 2
    body = "".join(
        f"id: {seq}\nevent: {kind}\ndata: {json.dumps(data | {'seq': seq})}\n\n"
        for seq, (kind, data) in enumerate(mutated)
    )
    with pytest.raises(AssertionError, match="Unexpected node/round sequence"):
        assert_happy_stream(httpx.Response(200, headers=response.headers, text=body))


def test_paste_articles_stream(client):
    payload = brief_payload([{"origin_type": "paste", "articles": [{
        "title": "Eval note", "content": STORY, "published_at": "2026-12-15T07:00:00Z"}]}])
    _, result, _ = assert_happy_stream(client.post("/api/briefs/stream", json=payload))
    assert result["sources"][0]["title"] == "Eval note"
    assert result["sources"][0]["origin_type"] == "paste"


def test_web_fetch_stream(client, monkeypatch):
    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, text=STORY, headers={"Content-Type": "text/plain"})

    install_fakes(monkeypatch, fetcher_factory=fetcher_factory(handler))
    payload = brief_payload([{"origin_type": "web", "urls": ["https://example.com/story"], "crawl": "fetch"}])
    _, result, _ = assert_happy_stream(client.post("/api/briefs/stream", json=payload))
    assert result["sources"][0]["origin_type"] == "web"
    assert result["sources"][0]["url"].startswith("https://example.com/story")


def test_ingest_failure_stream_order(client, monkeypatch):
    install_fakes(monkeypatch, fetcher_factory=fetcher_factory(lambda request: httpx.Response(404)))
    payload = brief_payload([{"origin_type": "web", "urls": ["https://example.com/story"]}])
    response = client.post("/api/briefs/stream", json=payload)
    assert response.status_code == 200
    events = parse_sse(response.text)
    assert [kind for kind, _ in events] == ["node_started", "node_finished", "warning", "error", "done"]
    assert assert_paired_nodes(events) == [("ingest", None)]
    assert events[1][1]["status"] == "failed"
    assert events[2][1]["code"] == "fetch_failed"
    assert events[3][1]["error"]["code"] == "no_articles"
    assert events[4][1]["status"] == "failed"


@pytest.mark.parametrize(
    ("filename", "mime", "data"),
    [
        ("note.md", "text/markdown", STORY.encode()),
        ("note.txt", "text/plain", STORY.encode()),
        ("note.txt", "text/plain", b"\xef\xbb\xbf" + STORY.encode()),
    ],
    ids=["md", "txt", "bom-txt"],
)
def test_upload_stream(client, filename, mime, data):
    response = post_upload(
        client, [{"origin_type": "upload", "file_field": "note"}], {"note": (filename, data, mime)}
    )
    _, result, _ = assert_happy_stream(response)
    source = result["sources"][0]
    assert source["origin_type"] == "upload" and source["title"] == filename
    assert source["source_sentences"][0]["text"] == LEAD
    assert "\ufeff" not in response.text


# 2. Disconnect abort ---------------------------------------------------------


def asgi_scope(spec_version, headers):
    return {"type": "http", "asgi": {"version": "3.0", "spec_version": spec_version},
            "method": "POST", "path": "/api/briefs/stream", "headers": headers, "query_string": b""}


@pytest.mark.parametrize("abort", ["disconnect", "send-failure", "task-cancel"])
def test_disconnect_during_fetch_saves_cancelled_run(client, monkeypatch, tmp_path, abort):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("VERIBRIEF_RUN_TIMEOUT_S", "6")
    first_fetch, release = Event(), Event()
    fetches, exits, signals, frames = [], [], [], []
    urls = ["https://example.com/first", "https://example.com/second"]
    body = json.dumps(brief_payload([{"origin_type": "web", "urls": urls}])).encode()

    class HeldFetcher:
        def fetch(self, url, *, deadline, cancel, respect_robots=None):
            fetches.append(url)
            if url == urls[0]:
                signals.append(cancel)
                first_fetch.set()
                release.wait(4)
            raise FetchError("fetch_failed")

        def close(self):
            exits.append("fetcher closed")

    class TrackedRepository(runtime.SQLiteRepository):
        def save_run(self, run):
            super().save_run(run)
            exits.append(f"saved {run.status}")

        def __exit__(self, *exc):
            super().__exit__(*exc)
            exits.append("repository closed")

    monkeypatch.setattr(runtime, "SQLiteRepository", TrackedRepository)

    @contextmanager
    def held_session(*, user):
        assert user is None
        with _REAL_BRIEF_SESSION(fetcher_factory=HeldFetcher) as workbench:
            if abort == "send-failure":
                workbench.keepalive_s = 0.05
            yield workbench

    monkeypatch.setattr(services, "brief_session", held_session)

    async def replay():
        incoming = asyncio.Queue()
        incoming.put_nowait({"type": "http.request", "body": body})
        failed_send = asyncio.Event()

        async def send(message):
            chunk = message.get("body", b"")
            if abort == "send-failure" and first_fetch.is_set() and chunk.startswith(b": ping"):
                failed_send.set()
                raise OSError("client went away")
            frames.append(chunk)

        async def wait_for(predicate):
            while not predicate():
                await asyncio.sleep(0.005)

        scope = asgi_scope("2.3" if abort == "disconnect" else "2.4", [(b"content-type", b"application/json")])
        task = asyncio.create_task(client.app(scope, incoming.get, send))
        try:
            await asyncio.wait_for(wait_for(first_fetch.is_set), 1)
            if abort == "disconnect":
                incoming.put_nowait({"type": "http.disconnect"})
            elif abort == "send-failure":
                await asyncio.wait_for(failed_send.wait(), 1)
            else:
                task.cancel()
            # The transport remains in flight until the server signals cancellation.
            await asyncio.wait_for(wait_for(signals[0].is_set), 0.5)
        finally:
            release.set()
            if abort == "task-cancel":
                with pytest.raises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 2)
            else:
                await asyncio.wait_for(task, 2)

    started = time.monotonic()
    asyncio.run(replay())
    assert time.monotonic() - started < 10
    assert fetches == urls[:1]
    assert exits == ["fetcher closed", "saved cancelled", "repository closed"]
    with closing(sqlite3.connect(tmp_path / "veribrief.sqlite")) as connection:
        assert connection.execute("select status from runs").fetchall() == [("cancelled",)]
    assert [event for event, _ in parse_sse(b"".join(frames).decode())] == ["node_started"]
    assert not [thread for thread in threads() if thread.name.startswith("veribrief-")]


# 3. §1 errors as plain JSON before the first SSE byte ------------------------


def test_byok_required_for_llm_crawl(client):
    payload = brief_payload([{"origin_type": "web", "urls": ["https://example.com/story"], "crawl": "llm"}])
    assert_error(client.post("/api/briefs/stream", json=payload), 400, "byok_required")


@pytest.mark.parametrize(
    "headers",
    [
        {"X-LLM-Base-URL": "https://llm.example/v1"},
        {"X-LLM-Model": "test-model"},
        {"X-LLM-Api-Key": "short"},
        {"X-LLM-Api-Key": FAKE_KEY, "X-LLM-Base-URL": "http://llm.example/v1"},
        {"X-LLM-Api-Key": FAKE_KEY, "X-LLM-Base-URL": "https://user@llm.example/v1"},
    ],
    ids=["base-no-key", "model-no-key", "key-too-short", "http-nonlocal", "userinfo"],
)
def test_invalid_llm_endpoint_headers(client, headers):
    assert_error(
        client.post("/api/briefs/stream", json=paste_payload(), headers=headers),
        400, "invalid_llm_endpoint",
    )


@pytest.mark.parametrize("ip", ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1"])
def test_invalid_llm_endpoint_deployed_dns(client, monkeypatch, ip):
    queries, provider_calls = [], []

    def fake_getaddrinfo(host, port, *args, **kwargs):
        queries.append(host)
        family, address = (socket.AF_INET6, (ip, port, 0, 0)) if ":" in ip else (socket.AF_INET, (ip, port))
        return [(family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", address)]

    def provider(request):
        provider_calls.append(request)
        return httpx.Response(500)

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(provider))
    headers = {"X-LLM-Api-Key": FAKE_KEY, "X-LLM-Base-URL": "https://llm.example/v1"}
    assert_error(client.post("/api/briefs/stream", json=paste_payload(), headers=headers),
                 400, "invalid_llm_endpoint")
    assert queries == ["llm.example"]
    assert provider_calls == []


@pytest.mark.parametrize("options", [{"verify": False}, {"backend": "local"}, {"dataset": "demo"}],
                           ids=["verify", "backend", "dataset"])
def test_option_not_allowed_when_dev_off(client, options):
    assert_error(client.post("/api/briefs/stream", json=paste_payload(options=options)),
                 400, "option_not_allowed")


def test_option_unavailable_sentence_transformer_deployed(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    error = assert_error(
        client.post("/api/briefs/stream", json=paste_payload(options={"embedding": "sentence_transformer"})),
        400, "option_unavailable",
    )
    assert "not installed" in error["message"]


@pytest.mark.parametrize(
    ("method", "path"),
    [("GET", "/api/nope"), ("GET", "/api/briefs/stream"), ("POST", "/api/health"), ("DELETE", "/api/health")],
)
def test_not_found_routes(client, method, path):
    assert_error(client.request(method, path), 404, "not_found")


def test_payload_too_large_body_with_content_length(client):
    assert_error(
        client.post("/api/briefs/stream", content=b"x" * 4_000_001,
                    headers={"Content-Type": "application/json", "Content-Length": "4000001"}),
        413, "payload_too_large",
    )


def test_payload_too_large_body_without_content_length(client):
    def chunks():
        for _ in range(5):
            yield b"x" * 1_000_000

    assert_error(
        client.post("/api/briefs/stream", content=chunks(), headers={"Content-Type": "application/json"}),
        413, "payload_too_large",
    )


def test_payload_too_large_file(client):
    files = {"note": ("note.txt", b"x" * 1_000_001, "text/plain")}
    assert_error(
        post_upload(client, [{"origin_type": "upload", "file_field": "note"}], files),
        413, "payload_too_large",
    )


def test_payload_too_large_eleven_files(client):
    files = [(f"f{i}", (f"f{i}.txt", STORY.encode(), "text/plain")) for i in range(11)]
    assert_error(
        post_upload(client, [{"origin_type": "upload", "file_field": "f0"}], files),
        413, "payload_too_large",
    )


@pytest.mark.parametrize(("field", "limit"), [("inputs", 20), ("articles", 50), ("urls", 10)])
def test_input_count_limit(client, monkeypatch, field, limit):
    install_fakes(monkeypatch, fetcher_factory=fetcher_factory(lambda request: httpx.Response(
        404 if request.url.path == "/robots.txt" else 200, text=STORY,
        headers={"Content-Type": "text/plain"},
    )))

    def inputs(count):
        if field == "inputs":
            return [{"origin_type": "paste", "text": STORY}] * count
        if field == "articles":
            return [{"origin_type": "paste", field: [{"content": STORY}] * count}]
        return [{"origin_type": "web", field: [f"https://example.com/{i}" for i in range(count)]}]

    def post(count):
        return client.post("/api/briefs/stream", json=brief_payload() | {"inputs": inputs(count)})

    assert parse_sse(post(limit).text)[-1][1]["status"] == "completed"
    assert_error(post(limit + 1), 413, "payload_too_large")
    assert_error(post(0), 422, "invalid_request")


def test_unsupported_media_type_request(client):
    assert_error(
        client.post("/api/briefs/stream", content=STORY, headers={"Content-Type": "text/plain"}),
        415, "unsupported_media_type",
    )


@pytest.mark.parametrize(
    ("filename", "mime"), [("note.pdf", "text/plain"), ("note.txt", "application/octet-stream")]
)
def test_unsupported_media_type_upload(client, filename, mime):
    files = {"note": (filename, STORY.encode(), mime)}
    assert_error(
        post_upload(client, [{"origin_type": "upload", "file_field": "note"}], files),
        415, "unsupported_media_type",
    )


def test_invalid_request_malformed_json(client):
    assert_error(
        client.post("/api/briefs/stream", content=b"{not json", headers={"Content-Type": "application/json"}),
        422, "invalid_request",
    )


@pytest.mark.parametrize("encoding", ["json", "multipart", "multipart-latin1"])
def test_invalid_encoding_paste(client, encoding):
    body = json.dumps(paste_payload(STORY + "SUFFIX")).encode().replace(b"SUFFIX", b"\xff")
    assert_error(post_request_bytes(client, body, encoding), 422, "invalid_encoding")


def post_request_bytes(client, body, encoding, *, complete=True):
    if encoding == "json":
        return client.post("/api/briefs/stream", content=body, headers={"Content-Type": "application/json"})
    header = "multipart/form-data; boundary=test-boundary"
    if encoding == "multipart-latin1":
        header += "; charset=iso-8859-1"
    content = b'--test-boundary\r\nContent-Disposition: form-data; name="request"\r\n\r\n' + body
    if complete:
        content += b"\r\n--test-boundary--\r\n"
    return client.post("/api/briefs/stream", content=content, headers={"Content-Type": header})


@pytest.mark.parametrize("encoding", ["json", "multipart", "multipart-latin1"])
def test_request_utf8_bom(client, encoding):
    body = b"\xef\xbb\xbf" + json.dumps(paste_payload(STORY.replace("RAG", "Đánh giá RAG")),
                                        ensure_ascii=False).encode()
    _, result, _ = assert_happy_stream(post_request_bytes(client, body, encoding))
    assert result["sources"][0]["source_sentences"][0]["text"].startswith("Đánh giá RAG")


def test_multipart_truncated_request(client):
    assert_error(post_request_bytes(client, json.dumps(paste_payload()).encode(), "multipart", complete=False),
                 422, "invalid_request")


def test_multipart_request_field_above_default_part_size(client):
    body = json.dumps(paste_payload()).encode().ljust(1_100_000)
    assert_happy_stream(post_request_bytes(client, body, "multipart"))


def test_invalid_request_unknown_field(client):
    payload = paste_payload()
    payload["bogus"] = 1
    assert_error(client.post("/api/briefs/stream", json=payload), 422, "invalid_request")


def test_invalid_request_naive_datetime(client):
    payload = brief_payload([{"origin_type": "paste", "articles": [
        {"content": STORY, "published_at": "2026-12-15T07:00:00"}]}])
    error = assert_error(client.post("/api/briefs/stream", json=payload), 422, "invalid_request")
    assert "published_at" in error["message"]


@pytest.mark.parametrize("length", ["-1", "+2", "2_0"])
def test_invalid_request_bad_content_length(client, length):
    body = json.dumps(paste_payload()).encode()
    assert_error(
        client.post("/api/briefs/stream", content=body,
                    headers={"Content-Type": "application/json", "Content-Length": length}),
        422, "invalid_request",
    )


@pytest.mark.parametrize("second", ["equal", "conflicting"])
def test_duplicate_content_length_headers(client, second):
    length = str(len(json.dumps(paste_payload()).encode())).encode()
    scope = asgi_scope("2.4", [(b"content-type", b"application/json"), (b"content-length", length),
                              (b"content-length", length if second == "equal" else b"-1")])
    messages = []

    async def receive():
        pytest.fail("The body was read before duplicate headers were rejected")

    async def send(message):
        messages.append(message)

    asyncio.run(client.app(scope, receive, send))
    start, body = messages
    assert_error(httpx.Response(start["status"], headers=start["headers"], content=body["body"]),
                 422, "invalid_request")


def test_invalid_request_missing_request_part(client):
    response = client.post(
        "/api/briefs/stream", files={"note": ("note.txt", STORY.encode(), "text/plain")}
    )
    assert_error(response, 422, "invalid_request")


def test_invalid_request_file_field_without_matching_part(client):
    files = {"other": ("note.txt", STORY.encode(), "text/plain")}
    assert_error(
        post_upload(client, [{"origin_type": "upload", "file_field": "note"}], files),
        422, "invalid_request",
    )


def test_invalid_encoding_upload(client):
    files = {"note": ("note.txt", b"\xff\xfe" + b"x" * 40, "text/plain")}
    assert_error(
        post_upload(client, [{"origin_type": "upload", "file_field": "note"}], files),
        422, "invalid_encoding",
    )


@pytest.mark.parametrize(
    "inputs",
    [
        [{"origin_type": "paste", "text": "short"}],
        [{"origin_type": "paste", "articles": [{"content": "tiny"}]}],
    ],
    ids=["text", "articles"],
)
def test_no_articles_all_inputs_too_short(client, inputs):
    assert_error(client.post("/api/briefs/stream", json=brief_payload(inputs)), 422, "no_articles")


# 4. invalid_request message hygiene ------------------------------------------


def test_invalid_request_never_echoes_secret_name_or_value(client):
    secret_name = "sk-live-SECRET"
    secret_value = "sk-live-SECRET-value-123456"

    top = paste_payload()
    top[secret_name] = 1
    response = client.post("/api/briefs/stream", json=top)
    assert_error(response, 422, "invalid_request")
    assert secret_name not in response.text and secret_value not in response.text

    nested = brief_payload(profile={"interests": ["RAG evaluation"], secret_name: 1})
    response = client.post("/api/briefs/stream", json=nested)
    error = assert_error(response, 422, "invalid_request")
    assert "profile" in error["message"]
    assert secret_name not in response.text

    bad_value = paste_payload(options={"top_k": secret_value})
    response = client.post("/api/briefs/stream", json=bad_value)
    error = assert_error(response, 422, "invalid_request")
    assert "options.top_k" in error["message"]
    assert secret_value not in response.text and secret_name not in response.text


# 5. Dev mode ------------------------------------------------------------------


def test_dev_mode_unverified_run_and_annotations(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    _, result, _ = assert_happy_stream(
        client.post("/api/briefs/stream", json=paste_payload(options={"verify": False}))
    )
    assert result["verified"] is False and result["export_markdown"] == ""
    assert result["items"]
    for item in result["items"]:
        assert item["status"] == "unverified" and item["summary"] == ""
        assert item["claims"] and all(not claim["published"] for claim in item["claims"])
    run_id = result["run_id"]
    claim_id = result["items"][0]["claims"][0]["id"]

    empty = client.get("/api/dev/annotations", params={"run_id": run_id})
    assert empty.status_code == 200 and empty.json() == []

    created = client.post("/api/dev/annotations", json={
        "run_id": run_id, "claim_id": claim_id, "label": "correct", "note": "Looks right"})
    assert created.status_code == 201
    assert set(created.json()) == {"id"} and created.json()["id"]

    listed = client.get("/api/dev/annotations", params={"run_id": run_id})
    assert listed.status_code == 200
    (entry,) = listed.json()
    assert entry["id"] == created.json()["id"]
    assert entry["run_id"] == run_id and entry["claim_id"] == claim_id
    assert entry["label"] == "correct" and entry["note"] == "Looks right"

    assert_error(client.get("/api/dev/annotations", params={"run_id": "run_missing"}), 404, "not_found")
    assert_error(client.post("/api/dev/annotations", json={
        "run_id": "run_missing", "claim_id": claim_id, "label": "correct"}), 404, "not_found")
    assert_error(client.post("/api/dev/annotations", json={
        "run_id": run_id, "claim_id": claim_id, "label": "bogus"}), 422, "invalid_request")


def test_dev_routes_are_404_when_dev_off(client):
    responses = [
        client.get("/api/dev/annotations", params={"run_id": "run_x"}),
        client.post("/api/dev/annotations", json={
            "run_id": "run_x", "claim_id": "cl_x", "label": "correct"}),
        client.get("/api/dev/anything"),
    ]
    unknown = client.get("/api/unknown")
    for response in responses:
        assert_error(response, 404, "not_found")
        assert response.json() == unknown.json()


# 6. BYOK redaction ------------------------------------------------------------


def _saved_run_json(run_id):
    with services.annotation_store() as repository:
        run = repository.get_run(run_id)
    assert run is not None
    return run.model_dump_json()


@pytest.mark.parametrize(("status", "error_kind"), [(400, "http_error"), (429, "rate_limit")])
def test_byok_provider_failure_redacts_secrets(client, monkeypatch, caplog, tmp_path, status, error_kind):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    patch_public_dns(monkeypatch)
    retry_after = "Wed, 21 Oct 2099 07:28:00 GMT"

    def handler(request):
        return httpx.Response(
            status,
            json={"error": f"{FAKE_KEY} {BASE_WITH_TOKEN} upstream-secret-body"},
            headers={"Retry-After": retry_after, "X-Echo": FAKE_KEY},
        )

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    headers = {"X-LLM-Api-Key": FAKE_KEY, "X-LLM-Base-URL": BASE_WITH_TOKEN, "X-LLM-Model": "test-model"}
    with caplog.at_level(logging.DEBUG):
        response = client.post("/api/briefs/stream", json=paste_payload(), headers=headers)
    assert response.status_code == 200
    events = parse_sse(response.text)
    started = next(p for e, p in events if e == "run_started")
    assert started["run_mode"] == "byok" and started["verification_backend"] == "llm"
    assert [e for e, _ in events].count("result") == 0
    error = next(p["error"] for e, p in events if e == "error")
    assert set(error) == {"code", "message", "stage", "error_kind"}
    assert error["code"] == "provider_error" and error["error_kind"] == error_kind
    failed = next(p for e, p in events if e == "node_finished" and p["status"] == "failed")
    assert failed["node"] == error["stage"] == "writer"
    assert failed["code"] == error["code"] and failed["error_kind"] == error_kind
    assert events[-1][0] == "done" and events[-1][1]["status"] == "failed"
    assert_no_secrets(response.text)
    assert_no_secrets(response.text, ("upstream-secret-body", retry_after))
    assert_no_secrets(caplog.text)
    saved = _saved_run_json(started["run_id"])
    assert_no_secrets(saved)
    trace = json.loads(saved)["trace"][-1]
    assert trace["stage"] == "writer" and trace["error_kind"] == error_kind
    db_bytes = (tmp_path / "veribrief.sqlite").read_bytes()
    for secret in (FAKE_KEY, "tok_SECRET"):
        assert secret.encode() not in db_bytes


def test_byok_success_redacts_secrets(client, monkeypatch, caplog, tmp_path):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    patch_public_dns(monkeypatch)
    seen = []
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(llm_success_handler(seen)))
    headers = {"X-LLM-Api-Key": FAKE_KEY, "X-LLM-Base-URL": BASE_WITH_TOKEN, "X-LLM-Model": "test-model"}
    with caplog.at_level(logging.DEBUG):
        response = client.post("/api/briefs/stream", json=paste_payload(), headers=headers)
    _, result, started = assert_happy_stream(response, run_mode="byok", private=True)
    assert seen and all(r.headers["authorization"] == f"Bearer {FAKE_KEY}" for r in seen)
    assert all("/v1/tok_SECRET/chat/completions" in str(r.url) for r in seen)
    assert_no_secrets(response.text)
    assert_no_secrets(caplog.text)
    assert_no_secrets(_saved_run_json(result["run_id"]))
    db_bytes = (tmp_path / "veribrief.sqlite").read_bytes()
    for secret in (FAKE_KEY, "tok_SECRET"):
        assert secret.encode() not in db_bytes
    assert started["backend"] == "local" and started["verification_backend"] == "llm"


def test_explicit_local_default_ignores_server_env_key(client, monkeypatch):
    server_key = "sk-server-environment-secret-123456"
    monkeypatch.setenv("LLM_API_KEY", server_key)
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "local")

    def from_env(cls):
        pytest.fail("Local mode read environment credentials")

    monkeypatch.setattr(Credentials, "from_env", classmethod(from_env))
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(400, json={"error": "unexpected provider call"})

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    response = client.post("/api/briefs/stream", json=paste_payload())
    _, _, started = assert_happy_stream(response, run_mode="local")
    assert started["backend"] == "local" and calls == []
    assert server_key not in response.text


# 7. Health --------------------------------------------------------------------


def assert_health(response, *, dev_mode, backend, storage_status, db_configured):
    assert response.status_code == 200
    body = response.json()
    expected = {"status", "version", "dev_mode", "modes", "storage", "db_configured", "llm"}
    if not dev_mode:
        expected.add("auth")
        assert body["auth"] == {"enabled": False}
    assert set(body) == expected
    assert body["version"] == version("veribrief") and body["dev_mode"] is dev_mode
    assert body["modes"] == {"local": True, "byok": True, "llm_crawl": "byok_only"}
    assert set(body["storage"]) == {"backend", "status"}
    assert body["storage"] == {"backend": backend, "status": storage_status}
    assert body["db_configured"] is db_configured
    assert body["status"] == ("degraded" if storage_status == "unavailable" else "ok")
    return body


def test_health_memory_not_configured(client):
    assert_health(client.get("/api/health"), dev_mode=False, backend="memory",
                  storage_status="not_configured", db_configured=False)


def test_health_sqlite_when_dev_on(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    assert_health(client.get("/api/health"), dev_mode=True, backend="sqlite",
                  storage_status="ok", db_configured=False)


def test_health_supabase_bad_port_unavailable(client, monkeypatch):
    dsn = "postgresql://user:fake-pw-secret@db.example.test:5432/db_secret"
    monkeypatch.setenv("DATABASE_URL", dsn)
    response = client.get("/api/health")
    assert_health(response, dev_mode=False, backend="supabase",
                  storage_status="unavailable", db_configured=True)
    for secret in (dsn, "db.example.test", "fake-pw-secret", "db_secret"):
        assert secret not in response.text


def test_health_supabase_6543_connect_failure(client, monkeypatch):
    dsn = "postgresql://user:fake-pw-secret@db.example.test:6543/db_secret"
    monkeypatch.setenv("DATABASE_URL", dsn)

    @contextmanager
    def boom(cls, url, *, scope):
        raise RuntimeError(f"connect failed for {url} fake-pw-secret")
        yield  # pragma: no cover

    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", classmethod(boom))
    response = client.get("/api/health")
    assert_health(response, dev_mode=False, backend="supabase",
                  storage_status="unavailable", db_configured=True)
    for secret in (dsn, "db.example.test", "fake-pw-secret", "db_secret"):
        assert secret not in response.text


# 8. 500 hygiene ---------------------------------------------------------------


def test_internal_error_returns_fixed_message_only(client, monkeypatch):
    def boom(self, *args, **kwargs):
        raise RuntimeError("secret sk-test-LEAKED /etc/passwd Traceback")

    monkeypatch.setattr(Workbench, "stream_brief", boom)
    response = client.post("/api/briefs/stream", json=paste_payload())
    assert_error(response, 500, "internal_error")
    assert response.json() == {"error": {"code": "internal_error",
                                          "message": "The brief could not be generated."}}
    for secret in ("sk-test-LEAKED", "/etc/passwd", "Traceback"):
        assert secret not in response.text


# 9. Layering ------------------------------------------------------------------


def test_api_import_boundary():
    allowed = {"fastapi", "starlette", "anyio", "veribrief.services", "veribrief.core"}
    for node in ast.walk(ast.parse(API_ENTRY.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            candidates = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0 and node.module
            candidates = [node.module] if node.module != "veribrief" else [
                f"veribrief.{alias.name}" for alias in node.names
            ]
        else:
            continue
        for candidate in candidates:
            assert candidate.split(".")[0] in sys.stdlib_module_names or any(
                candidate == root or candidate.startswith(root + ".") for root in allowed
            ), candidate
