"""Regression cases from the services and CLI review."""

import ast
import json
import socket
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event
from threading import enumerate as threads

import httpx
import pytest
from pydantic import ValidationError

from veribrief.cli.main import main
from veribrief.core.models import Article, CrawlEntry, Source
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.services import (
    BriefRequest,
    Workbench,
    export_json,
    export_markdown,
    refresh_corpus,
)
from veribrief.services.dto import BriefResult
from veribrief.storage.memory import MemoryRepository
from veribrief.storage.sqlite import SQLiteRepository

NOW = datetime(2026, 12, 16, 12, tzinfo=UTC)
STORY = "RAG evaluation measures whether answers are grounded in sources. The benchmark tests citations."
HEADERS = {"X-LLM-Api-Key": "synthetic-review-key"}


def _request(*, name="My brief", exclude=False, verify=True):
    return BriefRequest.model_validate(
        {
            "profile": {
                "name": name,
                "interests": ["RAG evaluation"],
                "excluded_topics": ["RAG evaluation"] if exclude else [],
            },
            "inputs": [{"origin_type": "paste", "text": STORY}],
            "options": {"verify": verify},
        }
    )


def _data(frame):
    return json.loads(next(line[6:] for line in frame.splitlines() if line.startswith("data: ")))


def _result(frames):
    payload = next(_data(frame) for frame in frames if "event: result\n" in frame)
    return BriefResult.model_validate({k: v for k, v in payload.items() if k not in {"seq", "ts"}})


def test_deployed_provider_connects_to_resolved_address_on_every_attempt(monkeypatch):
    answers = iter(["93.184.216.34", "93.184.216.35", "93.184.216.36"])
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a: [(None, None, None, None, (next(answers), 443))])
    connected = []

    def handler(request):
        connected.append((request.url.host, request.headers["host"], request.extensions.get("sni_hostname")))
        return httpx.Response(503 if len(connected) == 1 else 400)

    wb = Workbench(
        dev_mode=True, deployed=True, clock=lambda: NOW, provider_transport=httpx.MockTransport(handler)
    )
    list(wb.stream_brief(_request(), {**HEADERS, "X-LLM-Base-URL": "https://provider.example/model"}))
    assert connected == [
        ("93.184.216.35", "provider.example", "provider.example"),
        ("93.184.216.36", "provider.example", "provider.example"),
    ]


@pytest.mark.parametrize("disconnect", [False, True])
def test_cancel_waits_for_held_provider_and_persists_once(tmp_path, disconnect):
    entered = Event()
    closed = Event()
    requests = []
    saves = []

    class Transport(httpx.MockTransport):
        def close(self):
            closed.set()

    class RecordingRepository(SQLiteRepository):
        def save_run(self, run):
            saves.append(run.status)
            super().save_run(run)

    def held(request):
        requests.append(request)
        entered.set()
        time.sleep(1.35)
        return httpx.Response(503)

    db = tmp_path / "cancel.db"
    with RecordingRepository(db) as repo:
        wb = Workbench(
            repo,
            dev_mode=True,
            clock=lambda: NOW,
            provider_transport=Transport(held),
            run_timeout_s=3 if disconnect else 0.65,
            keepalive_s=0.015,
        )
        stream = wb.stream_brief(_request(), HEADERS)
        run_id = _data(next(stream))["run_id"]
        pending_worker = None
        try:
            for frame in stream:
                if frame.startswith(": ping") and entered.is_set():
                    pending_worker = next(t for t in threads() if t.name == f"veribrief-{run_id}")
                    break
            assert pending_worker is not None
            if disconnect:
                stream.close()
            else:
                payloads = [_data(f) for f in stream if not f.startswith(": ping")]
                assert payloads[-2]["error"]["code"] == "timeout"
                assert payloads[-1]["status"] == "failed"
            assert closed.is_set()
            assert not pending_worker.is_alive()
            assert len(requests) == 1
            assert 0 < requests[0].extensions["timeout"]["read"] <= (3 if disconnect else 0.65) + 1e-6  # float rounding of deadline - now
            assert repo.get_run(run_id).status == "cancelled"
            assert saves == ["cancelled"]
        finally:
            stream.close()
            if pending_worker is not None:
                pending_worker.join(5)
    with SQLiteRepository(db) as repo:
        assert repo.get_run(run_id).status == "cancelled"
        assert len(repo.list_runs(10)) == 1


def test_markdown_redacts_before_escaping(monkeypatch):
    from veribrief.rag.pipeline import Pipeline

    def complete(self):
        yield {"event": "run_started"}
        self.run.status = "completed"

    monkeypatch.setattr(Pipeline, "stream", complete)
    key = "review(key)[123]"
    endpoint = "https://provider.example/private(segment)"
    wb = Workbench(dev_mode=True, clock=lambda: NOW, provider_transport=httpx.MockTransport(lambda r: None))
    frames = list(
        wb.stream_brief(
            _request(name=f"Review {key} {endpoint} /private(segment)"),
            {"X-LLM-Api-Key": key, "X-LLM-Base-URL": endpoint},
        )
    )
    result = _result(frames)
    for output in ("".join(frames), json.dumps(export_json(result)), export_markdown(result)):
        unescaped = output.replace("\\", "")
        assert key not in unescaped and "/private(segment)" not in unescaped
    assert result.export_markdown == export_markdown(result)


@pytest.mark.parametrize("verified", [True, False])
def test_empty_run_export_retains_verification(tmp_path, capsys, verified):
    db = tmp_path / "export.db"
    with SQLiteRepository(db) as repo:
        wb = Workbench(repo, dev_mode=True, clock=lambda: NOW)
        result = _result(wb.stream_brief(_request(exclude=True, verify=verified), {}))
        assert result.items == []
        assert bool(result.export_markdown) is verified
        assert result.verified is verified
    for fmt in ("md", "json"):
        code = main(["export", result.run_id, "--db", str(db), "--format", fmt])
        out, err = capsys.readouterr()
        if verified:
            assert code == 0 and out and not err
        else:
            assert code == 3 and not out and "export_unverified" in err


def _run_cli(tmp_path, capsys, command, corpus, *, variants=None):
    profile = tmp_path / "profile.json"
    profile.write_text(json.dumps({"interests": ["RAG evaluation"]}), encoding="utf-8")
    data = tmp_path / "corpus.json"
    data.write_text(json.dumps(corpus), encoding="utf-8")
    argv = [command, "--corpus", str(data), "--profile", str(profile)]
    if command == "experiment":
        config = tmp_path / "config.json"
        config.write_text(json.dumps(variants or [{"name": "base"}]), encoding="utf-8")
        argv += ["--config", str(config)]
    if command == "ablate":
        argv += ["--toggle", "deduplicate"]
    code = main(argv, clock=lambda: NOW)
    out, err = capsys.readouterr()
    return code, json.loads(out) if out else None, err


@pytest.mark.parametrize("command", ["eval", "ablate", "experiment"])
@pytest.mark.parametrize("mixed", [True, False])
def test_cli_corpus_excludes_future(tmp_path, capsys, command, mixed):
    current = {"url": "https://example.test/now", "published_at": NOW.isoformat(), "content": STORY}
    future = {
        **current,
        "url": "https://example.test/future",
        "published_at": "2099-01-01T00:00:00Z",
        "content": "Compiler benchmarks compare execution speed across several distinct hardware architectures.",
    }
    code, payload, _ = _run_cli(
        tmp_path,
        capsys,
        command,
        [current, future] if mixed else [future],
        variants=[{"as_of": future["published_at"]}],
    )
    assert code == 0
    if command == "ablate":
        results = [payload["baseline"], payload["ablated"]]
    elif command == "experiment":
        results = [item["metrics"] for item in payload["results"]]
    else:
        results = [payload]
    assert all(result["items"] == int(mixed) for result in results)


def test_url_less_evaluation_matches_web_evidence(tmp_path, capsys):
    item = {"published_at": NOW.isoformat(), "content": STORY}
    local = _run_cli(tmp_path, capsys, "eval", [item])
    web = _run_cli(tmp_path, capsys, "eval", [{**item, "url": "https://example.test/story"}])
    assert local[0] == web[0] == 0
    assert local[1]["published"] == web[1]["published"] > 0


def test_cli_rejects_duplicate_corpus_ids(tmp_path, capsys):
    item = {"id": "duplicate", "url": "https://example.test/first", "content": STORY}
    assert _run_cli(tmp_path, capsys, "eval", [item, {**item, "url": "https://example.test/second"}])[0] == 2


@pytest.mark.parametrize("command", ["eval", "ablate", "experiment"])
def test_failed_variant_returns_generic_exit_one(tmp_path, capsys, monkeypatch, command):
    from veribrief.rag.pipeline import Pipeline

    def fail(self, **kwargs):
        self.run.status = "failed"
        self.run.error = "private diagnostic"
        return self.run

    monkeypatch.setattr(Pipeline, "execute", fail)
    code, result, err = _run_cli(
        tmp_path, capsys, command, [{"url": "https://example.test/story", "content": STORY}]
    )
    assert code == 1 and result is None and "internal_error" in err and "private diagnostic" not in err


def _source():
    return Source(id="src_review", kind="web", locator="https://example.test/story", shared=True)


def _fetcher(handler):
    def mock(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return handler(request)

    return SafeFetcher(transport=httpx.MockTransport(mock), resolver=lambda host: ["93.184.216.34"])


def test_refresh_failed_upsert_does_not_count_updates(monkeypatch):
    repo = MemoryRepository(clock=lambda: NOW)
    repo.upsert_source(_source())

    def fail(*a, **kw):
        raise RuntimeError("private storage failure")

    monkeypatch.setattr(repo, "upsert_articles", fail)
    with _fetcher(lambda _: httpx.Response(200, text=STORY)) as fetcher:
        result = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert (result["fetched"], result["inserted"], result["updated"]) == (0, 0, 0)
    assert result["errors_count"] == 1


def test_refresh_failed_fetch_keeps_previous_crawl_entry():
    repo = MemoryRepository(clock=lambda: NOW)
    source = _source()
    repo.upsert_source(source)
    previous = CrawlEntry(
        url=source.locator,
        status_code=304,
        etag="prior",
        fetched_at=NOW,
        expires_at=NOW + timedelta(days=1),
    )
    repo.put_crawl(previous)
    with _fetcher(lambda _: httpx.Response(503)) as fetcher:
        result = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert result["errors"] == [{"source_id": source.id, "code": "fetch_failed"}]
    assert repo.get_crawl(source.locator) == previous


def test_source_rejects_nonopaque_id():
    with pytest.raises(ValidationError):
        Source(id="https://legacy.example/confidential", kind="web", locator=_source().locator)


def test_refresh_sanitizes_legacy_ids_and_unknown_codes(monkeypatch):
    class Failure(Exception):
        code = "private_token"

    repo = MemoryRepository(clock=lambda: NOW)
    bad = _source().model_copy(update={"id": "https://legacy.example/confidential"})
    monkeypatch.setattr(repo, "list_sources", lambda: [bad])

    def fail(*a, **kw):
        raise Failure

    with _fetcher(fail) as fetcher:
        errors = refresh_corpus(repo, fetcher=fetcher, now=NOW)["errors"]
    assert errors == [{"source_id": "unknown", "code": "fetch_failed"}]


def test_citation_escapes_markdown_in_web_url():
    url = "https://example.test/[label](destination)"
    article = Article(
        id="a_safe",
        url=url,
        title="RAG evaluation",
        source="example.test",
        published_at=NOW,
        content=STORY,
    )
    wb = Workbench(MemoryRepository([article], clock=lambda: NOW), dev_mode=True, clock=lambda: NOW)
    result = _result(wb.stream_brief(_request(), {}))
    citation, *_ = [
        line
        for line in export_markdown(result).splitlines()
        if "Citation" in line and url in line.replace("\\", "")
    ]
    assert "[label](destination)" not in citation


def test_cli_adapter_does_not_import_rag_or_ingestion():
    cli_directory = Path(__file__).resolve().parents[1] / "src" / "veribrief" / "cli"
    imports = {
        node.module
        for path in cli_directory.glob("*.py")
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ImportFrom) and node.module
    }
    assert not any(name.startswith(("veribrief.rag", "veribrief.ingestion")) for name in imports)


def test_refresh_never_invokes_a_fetcher_factory():
    repo = MemoryRepository(clock=lambda: NOW)
    repo.upsert_source(_source())
    calls = []

    def factory():
        calls.append(True)
        return _fetcher(lambda _: httpx.Response(200, text=STORY))

    refresh_corpus(repo, fetcher=factory, now=NOW)
    assert not calls
