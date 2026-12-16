"""Offline regression coverage for the second services review."""

import gzip
import json
import logging
import time
import tracemalloc
from contextlib import closing
from datetime import UTC, datetime
from random import Random
from threading import Event
from threading import enumerate as active_threads
from uuid import UUID

import httpx
import pytest

from veribrief.cli.main import main
from veribrief.core.config import Credentials
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.rag.pipeline import Pipeline
from veribrief.rag.providers import ProviderError, ProviderSession
from veribrief.services import (
    BriefRequest,
    BriefResult,
    Workbench,
    WorkbenchError,
    export_json,
    export_markdown,
)
from veribrief.services._sse import stream_sse
from veribrief.storage.memory import MemoryRepository

NOW = datetime(2026, 12, 16, 12, tzinfo=UTC)
KEY = "mock(key)[12]!xy"
ENDPOINT = "https://provider.example/private(segment)"
STORY = "RAG evaluation measures whether answers are grounded in sources."
LIMIT = 2_000_000


def _request(name="My brief"):
    return BriefRequest.model_validate(
        {
            "profile": {"name": name, "interests": ["RAG evaluation"]},
            "inputs": [{"origin_type": "paste", "text": STORY}],
        }
    )


def _payload(frame):
    return json.loads(next(line[6:] for line in frame.splitlines() if line.startswith("data: ")))


@pytest.mark.parametrize("length", [*range(1, 8), 15, 513])
def test_byok_header_rejects_keys_outside_new_length_policy(length):
    with pytest.raises(WorkbenchError) as error:
        Workbench(clock=lambda: NOW).stream_brief(_request(), {"X-LLM-Api-Key": "z" * length})
    assert (error.value.code, error.value.status) == ("invalid_llm_endpoint", 400)


def test_cli_rejects_short_environment_key_before_work(tmp_path, monkeypatch, capsys):
    key = "mock(key)[12]!x"
    assert len(key) == 15
    monkeypatch.setenv("VERIBRIEF_TEST_SHORT_KEY", key)
    db = tmp_path / "unused.db"
    code = main(
        [
            "brief",
            "--profile",
            str(tmp_path / "unused.json"),
            "--input",
            str(tmp_path / "unused.md"),
            "--db",
            str(db),
            "--llm-key-env",
            "VERIBRIEF_TEST_SHORT_KEY",
        ]
    )
    out, err = capsys.readouterr()
    assert code == 3 and "invalid_llm_endpoint" in err
    assert not out and key not in err and not db.exists()


def test_literal_key_redaction_for_adjacent_punctuation_across_all_outputs(monkeypatch):
    def complete(self):
        yield {"event": "run_started"}
        self.run.status = "completed"

    monkeypatch.setattr(Pipeline, "stream", complete)
    assert len(KEY) == 16
    wb = Workbench(clock=lambda: NOW)
    frames = list(
        wb.stream_brief(
            _request(f"left{KEY}right /private(segment)"),
            {"X-LLM-Api-Key": KEY, "X-LLM-Base-URL": ENDPOINT},
        )
    )
    payload = next(_payload(frame) for frame in frames if "event: result\n" in frame)
    result = BriefResult.model_validate({k: v for k, v in payload.items() if k not in {"ts", "seq"}})
    saved = wb.repository.get_run(result.run_id)
    for output in (
        "".join(frames),
        saved.model_dump_json(),
        json.dumps(export_json(result)),
        export_markdown(result),
    ):
        assert KEY not in output.replace("\\", "")
        assert "/private(segment)" not in output.replace("\\", "")
    assert result.profile.name == saved.profile.name == "left[REDACTED]right [REDACTED]"


def test_confidential_run_id_collision_is_rejected_before_streaming(monkeypatch):
    monkeypatch.setattr(
        "veribrief.services.workbench.uuid4", lambda: UUID("12345678-9abc-def0-1234-56789abcdef0")
    )
    with pytest.raises(WorkbenchError) as error:
        Workbench(clock=lambda: NOW).stream_brief(_request(), {"X-LLM-Api-Key": "123456789abcdef0"})
    assert error.value.code == "internal_error"


@pytest.mark.parametrize("redirect", [False, True])
def test_sharp_s_host_uses_one_ascii_identity(redirect):
    expected_host = "xn--fa-hia.test"
    expected_authority = f"{expected_host}:8443"
    calls = []
    resolved = []

    def resolve(host):
        resolved.append(host)
        return ["93.184.216.34"]

    def handler(request):
        host, path = request.headers["Host"], request.url.path
        calls.append((host, request.extensions["sni_hostname"], path))
        if path == "/robots.txt":
            return httpx.Response(404)
        if host == "start.test":
            return httpx.Response(302, headers={"Location": "https://faß.test:8443/story".encode()})
        return httpx.Response(200, text=STORY)

    with SafeFetcher(transport=httpx.MockTransport(handler), resolver=resolve) as fetcher:
        result = fetcher.fetch("https://start.test/post" if redirect else "https://faß.test:8443/story")
    assert result.url == f"https://{expected_authority}/story"
    assert calls[-2:] == [
        (expected_authority, expected_host, "/robots.txt"),
        (expected_authority, expected_host, "/story"),
    ]
    assert resolved[-2:] == [expected_host, expected_host]


class _Fragments(httpx.SyncByteStream):
    def __init__(self, data, width):
        self.data = data
        self.width = width
        self.read = 0
        self.closed = False

    def __iter__(self):
        for offset in range(0, len(self.data), self.width):
            chunk = self.data[offset : offset + self.width]
            self.read += len(chunk)
            yield chunk

    def close(self):
        self.closed = True


def _session(stream, encoding="identity"):
    def handler(request):
        return httpx.Response(200, headers={"Content-Encoding": encoding}, stream=stream)

    return ProviderSession(Credentials(llm_api_key=KEY), httpx.MockTransport(handler))


def _post(session):
    return session._post(ENDPOINT + "/chat/completions", KEY, {})


def test_provider_one_byte_fragments_have_bounded_allocation():
    width = 131_072
    stream = _Fragments(b'{"data":"' + b"x" * width + b'"}', 1)
    with closing(_session(stream)) as session:
        tracemalloc.start()
        try:
            result = _post(session)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
    assert len(result["data"]) == width
    assert stream.closed and peak < 3_000_000


@pytest.mark.parametrize("encoding", ["identity", "gzip"])
def test_provider_accepts_exact_response_limit(encoding):
    data = b"{}" + b" " * (LIMIT - 2)
    stream = _Fragments(gzip.compress(data) if encoding == "gzip" else data, 8192)
    with closing(_session(stream, encoding)) as session:
        assert _post(session) == {}
    assert stream.closed


@pytest.mark.parametrize("encoding", ["identity", "gzip"])
def test_provider_closes_stream_when_wire_or_decoded_limit_exceeded(encoding):
    data = b"{}" + b" " * (LIMIT + 100_000)
    # For gzip only the decoded size crosses the limit. A trailing member detects early close.
    wire = gzip.compress(data) + gzip.compress(b" " * 5000) if encoding == "gzip" else data
    stream = _Fragments(wire, 64 if encoding == "gzip" else 4096)
    with closing(_session(stream, encoding)) as session:
        with pytest.raises(ProviderError, match="API response exceeded the size limit"):
            _post(session)
        assert session.calls == 1 and stream.closed and stream.read < len(wire)


def test_gzip_provider_response_has_a_separate_wire_limit():
    uncompressed = Random(0).randbytes(LIMIT - 1)
    wire = gzip.compress(uncompressed)
    assert len(uncompressed) < LIMIT < len(wire)
    stream = _Fragments(wire, 8192)
    with closing(_session(stream, "gzip")) as session:
        with pytest.raises(ProviderError, match="API response exceeded the size limit"):
            _post(session)
    assert stream.closed


def test_held_provider_joins_only_until_original_deadline_and_saves_once():
    release = Event()
    entered = Event()
    closed = Event()
    calls = []
    saved = []

    class Transport(httpx.MockTransport):
        def close(self):
            closed.set()

    class Repository(MemoryRepository):
        def save_run(self, run):
            saved.append(run.status)
            super().save_run(run)

    def handler(request):
        calls.append(request)
        entered.set()
        release.wait(5)
        return httpx.Response(503)

    repo = Repository(clock=lambda: NOW)
    wb = Workbench(
        repo, clock=lambda: NOW, run_timeout_s=0.60, keepalive_s=0.015, provider_transport=Transport(handler)
    )
    started = time.monotonic()
    stream = wb.stream_brief(_request(), {"X-LLM-Api-Key": KEY})
    run_id = _payload(next(stream))["run_id"]
    worker = next(t for t in active_threads() if t.name == f"veribrief-{run_id}")
    try:
        terminal = [
            _payload(frame) for frame in stream if "event: error\n" in frame or "event: done\n" in frame
        ]
        elapsed = time.monotonic() - started
        assert entered.is_set() and len(calls) == 1
        assert elapsed < 2.05
        assert terminal[0]["error"]["code"] == "timeout" and terminal[1]["status"] == "failed"
        assert saved == ["cancelled"] and repo.get_run(run_id).status == "cancelled"
    finally:
        release.set()
        worker.join(2)
    assert closed.is_set() and not worker.is_alive() and len(calls) == 1 and saved == ["cancelled"]


@pytest.mark.parametrize("disconnect", [False, True])
def test_cancelled_save_failure_preserves_wire_protocol(disconnect, caplog):
    attempts = []

    def work(bridge, started):
        bridge.emit("node_started", node="ingest")
        bridge.cancel_event.wait(2)

    def save(snapshot, cancelled, started):
        attempts.append(cancelled)
        raise RuntimeError("synthetic confidential storage detail")

    stream = stream_sse("run_test", lambda: NOW, 0.10, 0.015, work, save)
    assert "event: node_started" in next(stream)
    with caplog.at_level(logging.WARNING):
        if disconnect:
            stream.close()
            assert list(stream) == []
        else:
            frames = [frame for frame in stream if not frame.startswith(": ping")]
            assert len(frames) == 2
            assert _payload(frames[0])["error"]["code"] == "timeout"
            assert _payload(frames[1])["status"] == "failed"
    assert attempts == [True]
    assert "cancelled run" in caplog.text.lower()
    assert "synthetic confidential" not in caplog.text
