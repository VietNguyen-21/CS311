import json
import re
import sqlite3
from datetime import timedelta
from email.utils import formatdate
from importlib.util import find_spec

import httpx
import pytest

from veribrief.cli.main import main
from veribrief.core.models import (
    Article,
    Claim,
    DigestItem,
    DigestRun,
    Evidence,
    Profile,
    RunOptions,
    Source,
    utcnow,
)
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.services import Workbench
from veribrief.storage.sqlite import SQLiteRepository

STORY = (
    "RAG evaluation measures whether output is grounded in a source. "
    "The benchmark tests citations."
)
FIRST = STORY.split(". ")[0] + "."


def _json_file(path, data):
    path.write_text(json.dumps(data), encoding="utf-8")
    return str(path)


def _brief_files(tmp_path):
    profile = _json_file(tmp_path / "profile.json", {"interests": ["RAG evaluation"]})
    story = tmp_path / "story.md"
    story.write_text(STORY, encoding="utf-8")
    return profile, str(story)


def _brief(tmp_path, capsys, *extra, db=None, **hooks):
    profile, story = _brief_files(tmp_path)
    db = db or (tmp_path / "cli.sqlite")
    argv = ["brief", "--profile", profile, "--input", story, *extra, "--db", str(db)]
    code = main(argv, **hooks)
    out, err = capsys.readouterr()
    return code, out, err, db


def _run_id(markdown):
    match = re.search(r"Run ID: (\S+)", markdown)
    assert match
    return match.group(1)


def _export(db, run_id, fmt, capsys):
    code = main(["export", run_id, "--format", fmt, "--db", str(db)])
    out, err = capsys.readouterr()
    return code, out, err


def test_help_and_usage_exit_codes(capsys):
    assert main(["--help"]) == 0
    out, _ = capsys.readouterr()
    assert "brief" in out and "ablate" in out
    assert main([]) == 2
    assert main(["nope"]) == 2
    assert main(["brief"]) == 2
    capsys.readouterr()
    assert main(["brief", "--llm-key", "swordfish-secret"]) == 2
    _, err = capsys.readouterr()
    assert "swordfish-secret" not in err


def test_brief_markdown_citations_and_stored_run(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("LLM_API_KEY", "env-key-must-not-be-used")
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(400, json={"error": "unexpected provider call"})

    code, out, err, db = _brief(
        tmp_path, capsys, provider_transport=httpx.MockTransport(handler)
    )
    assert code == 0
    assert calls == []  # Local mode never reads env credentials
    assert "env-key-must-not-be-used" not in out + err
    assert "ingest" in err and "load" in err
    assert FIRST in out and "Citation 1" in out and "sentence_id: 0" in out
    run_id = _run_id(out)
    with SQLiteRepository(db) as repo:
        run = repo.get_run(run_id)
    assert run is not None and run.status == "completed"

    code, md, _ = _export(db, run_id, "md", capsys)
    assert code == 0 and FIRST in md
    code, raw, _ = _export(db, run_id, "json", capsys)
    assert code == 0
    data = json.loads(raw)
    assert "trace" not in data
    assert data["items"][0]["claims"]
    assert all(claim["published"] for claim in data["items"][0]["claims"])
    assert data["items"][0]["contradicted_claims"] == []


def test_global_db_before_subcommand(tmp_path, capsys):
    profile, story = _brief_files(tmp_path)
    db = tmp_path / "global.sqlite"
    code = main(["--db", str(db), "brief", "--profile", profile, "--input", story])
    out, _ = capsys.readouterr()
    assert code == 0 and FIRST in out
    with SQLiteRepository(db) as repo:
        assert repo.get_run(_run_id(out)) is not None


def test_brief_json_top_k_and_language(tmp_path, capsys):
    code, out, _, _ = _brief(tmp_path, capsys, "--json", "--top-k", "5", "--language", "en")
    assert code == 0
    data = json.loads(out)
    assert data["run_mode"] == "local"
    assert data["items"] and all(c["published"] for c in data["items"][0]["claims"])


def test_brief_url_uses_web_fetch(tmp_path, capsys):
    profile, _ = _brief_files(tmp_path)
    db = tmp_path / "url.sqlite"

    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, text=STORY, headers={"Content-Type": "text/plain"})

    fetcher_factory = lambda: SafeFetcher(  # noqa: E731
        transport=httpx.MockTransport(handler), resolver=lambda host: ["8.8.8.8"]
    )
    code = main(
        ["brief", "--profile", profile, "--input", "https://example.com/story",
         "--db", str(db)],
        fetcher_factory=fetcher_factory,
    )
    out, err = capsys.readouterr()
    assert code == 0
    assert FIRST in out and "ingest" in err


def test_byok_key_env_used_and_never_printed(tmp_path, capsys, monkeypatch):
    key = "super-secret-cli-key-12345"
    endpoint = "https://example.test/secret-path"
    monkeypatch.setenv("VERIBRIEF_TEST_LLM_KEY", key)
    seen = []

    def handler(request):
        seen.append(request.headers.get("Authorization"))
        return httpx.Response(400, json={"error": f"{key} {endpoint}"})

    transport = httpx.MockTransport(handler)
    code, out, err, _ = _brief(
        tmp_path, capsys, "--llm-base-url", endpoint, "--llm-model", "test-model",
        "--llm-key-env", "VERIBRIEF_TEST_LLM_KEY", provider_transport=transport,
    )
    assert seen == [f"Bearer {key}"]
    assert code == 3 and "provider_error" in err
    assert key not in out + err and "secret-path" not in out + err

    extra = ("--llm-key-env", "VERIBRIEF_TEST_MISSING_KEY")
    code, out, err, _ = _brief(tmp_path, capsys, *extra, provider_transport=transport)
    assert code == 2 and key not in out + err

    code, out, err, _ = _brief(
        tmp_path, capsys, "--llm-base-url", "https://example.com",
        provider_transport=transport,
    )
    assert code == 3 and "invalid_llm_endpoint" in err
    assert key not in out + err


def test_export_source_expired_after_purge(tmp_path, capsys):
    db = tmp_path / "seed.sqlite"
    now = utcnow()
    seeded = Article(
        id="a_seed",
        url="veribrief://upload/a_seed",
        title="Seeded story",
        source="story.md",
        published_at=now - timedelta(minutes=5),
        fetched_at=now - timedelta(minutes=5),
        content=STORY,
        origin_type="upload",
    )
    with SQLiteRepository(db) as repo:
        repo.upsert_articles([seeded], retention_hours=48)

    code, out, _, _ = _brief(tmp_path, capsys, db=db)
    assert code == 0
    run_id = _run_id(out)

    code, raw, _ = _export(db, run_id, "json", capsys)
    assert code == 0
    sources = json.loads(raw)["sources"]
    assert sources[0]["source_expired"] is False
    assert [s["text"] for s in sources[0]["source_sentences"]] == [FIRST, "The benchmark tests citations."]

    conn = sqlite3.connect(db)
    try:
        conn.execute(
            "update articles set expires_at = ?",
            ((now - timedelta(minutes=1)).isoformat(),),
        )
        conn.commit()
    finally:
        conn.close()

    code = main(["refresh", "--purge-only", "--db", str(db)])
    out, _ = capsys.readouterr()
    assert code == 0
    summary = json.loads(out)
    assert summary["purged"] == 1 and summary["fetched"] == 0

    code, raw, _ = _export(db, run_id, "json", capsys)
    assert code == 0
    data = json.loads(raw)
    assert data["sources"][0]["source_expired"] is True
    assert data["sources"][0]["source_sentences"] == []
    assert FIRST in json.dumps(data["items"])


def test_refresh_purge_only_and_fetch(tmp_path, capsys):
    db = tmp_path / "refresh.sqlite"
    now = utcnow()
    expired = Article(
        id="a_expired",
        url="https://example.com/expired",
        title="Expired story",
        source="example.com",
        published_at=now - timedelta(hours=6),
        fetched_at=now - timedelta(hours=5),
        content=STORY,
    )
    with SQLiteRepository(db) as repo:
        repo.upsert_articles([expired], retention_hours=1)
        repo.upsert_source(
            Source(id="src-cli-rss", kind="rss", locator="https://a.example/feed.xml",
                   retention_hours=24, shared=True)
        )

    code = main(["refresh", "--purge-only", "--db", str(db)])
    out, _ = capsys.readouterr()
    assert code == 0
    summary = json.loads(out)
    assert set(summary) == {
        "fetched", "inserted", "updated", "purged", "errors", "errors_count", "duration_ms",
    }
    assert summary["purged"] == 1 and summary["fetched"] == 0 and summary["errors"] == []

    pub_date = formatdate((now - timedelta(hours=1)).timestamp(), usegmt=True)
    feed = (
        '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>D</title>'
        f"<item><title>Fresh story</title><link>https://news.example/one</link>"
        f"<description><![CDATA[{STORY}]]></description><pubDate>{pub_date}</pubDate></item>"
        "</channel></rss>"
    ).encode()

    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(
            200, content=feed, headers={"Content-Type": "application/rss+xml"}
        )

    fetcher_factory = lambda: SafeFetcher(  # noqa: E731
        transport=httpx.MockTransport(handler), resolver=lambda host: ["8.8.8.8"]
    )
    code = main(["refresh", "--db", str(db)], fetcher_factory=fetcher_factory)
    out, _ = capsys.readouterr()
    assert code == 0
    summary = json.loads(out)
    assert (summary["fetched"], summary["inserted"], summary["updated"]) == (1, 1, 0)
    assert summary["errors"] == []


def test_annotate_add_list_and_errors(tmp_path, capsys):
    code, out, _, db = _brief(tmp_path, capsys)
    assert code == 0
    run_id = _run_id(out)
    _, raw, _ = _export(db, run_id, "json", capsys)
    claim_id = json.loads(raw)["items"][0]["claims"][0]["id"]

    code = main(["annotate", run_id, "--claim", claim_id, "--label", "correct",
                 "--note", "Looks right", "--db", str(db)])
    out, _ = capsys.readouterr()
    assert code == 0 and json.loads(out)["id"]

    code = main(["annotate", run_id, "--list", "--db", str(db)])
    out, _ = capsys.readouterr()
    assert code == 0
    entries = json.loads(out)
    assert len(entries) == 1
    assert entries[0]["claim_id"] == claim_id
    assert entries[0]["label"] == "correct" and entries[0]["note"] == "Looks right"

    assert main(["annotate", run_id, "--db", str(db)]) == 2
    assert main(["annotate", "run_missing", "--claim", "cl_x",
                 "--label", "correct", "--db", str(db)]) == 2
    capsys.readouterr()


def _corpus_and_profile(tmp_path):
    corpus = _json_file(
        tmp_path / "corpus.json",
        [{
            "id": "a_eval",
            "url": "https://example.com/eval",
            "title": "RAG evaluation study",
            "source": "example.com",
            "published_at": "2026-12-15T08:00:00Z",
            "content": STORY,
        }],
    )
    profile = _json_file(tmp_path / "profile.json", {"interests": ["RAG evaluation"]})
    return corpus, profile


def test_eval_and_ablate_metric_shapes(tmp_path, capsys):
    corpus, profile = _corpus_and_profile(tmp_path)
    metric_keys = {"published", "supported", "contradicted", "withheld_items", "latency_ms"}

    assert main(["eval", "--corpus", corpus, "--profile", profile]) == 0
    out, _ = capsys.readouterr()
    metrics = json.loads(out)
    assert metric_keys <= set(metrics)
    assert metrics["published"] >= 1 and metrics["supported"] >= 1
    assert metrics["contradicted"] >= 0 and metrics["latency_ms"] >= 0

    for toggle in ("deduplicate", "verify"):
        argv = ["ablate", "--corpus", corpus, "--profile", profile, "--toggle", toggle]
        assert main(argv) == 0
        out, _ = capsys.readouterr()
        payload = json.loads(out)
        assert payload["toggle"] == toggle
        assert metric_keys <= set(payload["baseline"])
        assert metric_keys <= set(payload["toggled"])
        assert payload["baseline"]["published"] >= 1
        if toggle == "verify":
            assert payload["toggled"]["published"] == 0


def test_experiment_happy_path_and_missing_models(tmp_path, capsys):
    corpus, profile = _corpus_and_profile(tmp_path)
    config = _json_file(
        tmp_path / "exp.json",
        [{"name": "base"}, {"name": "no-dedup", "deduplicate": False}],
    )
    argv = ["experiment", "--config", config, "--corpus", corpus, "--profile", profile]
    assert main(argv) == 0
    out, _ = capsys.readouterr()
    results = json.loads(out)["results"]
    assert [r["name"] for r in results] == ["base", "no-dedup"]
    assert all(r["metrics"]["published"] >= 1 for r in results)

    if find_spec("sentence_transformers") is not None:
        pytest.skip("sentence-transformers installed; missing-extra path not applicable")
    bad = _json_file(
        tmp_path / "exp_st.json", [{"name": "st", "embedding": "sentence_transformer"}]
    )
    argv = ["experiment", "--config", bad, "--corpus", corpus, "--profile", profile]
    assert main(argv) == 3
    out, err = capsys.readouterr()
    assert out == ""
    assert "--extra models" in err and "not installed" in err


def test_export_unverified_exit_3(tmp_path, capsys):
    db = tmp_path / "unverified.sqlite"
    now = utcnow()
    claim = Claim(
        id="cl_dev",
        text=FIRST,
        verdict="supported",
        evidence=[Evidence(article_id="a_dev", sentence_id=0, quote=FIRST,
                           url="veribrief://upload/a_dev")],
    )
    item = DigestItem(
        id="item_dev", title="Dev story", article_ids=["a_dev"],
        url="veribrief://upload/a_dev", source="dev.md", published_at=now,
        content_kind="full_text", rank_score=1.0, ranking_reason="dev",
        claims=[claim], status="unverified",
    )
    run = DigestRun(
        run_id="run_devunverified", created_at=now,
        profile=Profile(id="p_dev", name="Dev", interests=["RAG evaluation"]),
        options=RunOptions(dataset="live", verify=False),
        status="completed", mode="demo", backend="local",
        verification_backend="local", prompt_version="p1", pipeline_version="0.1.0",
        items=[item],
    )
    with SQLiteRepository(db) as repo:
        repo.save_run(run)
    code, out, err = _export(db, "run_devunverified", "md", capsys)
    assert code == 3 and "export_unverified" in err and out == ""


def test_unexpected_error_exit_1_without_traceback(tmp_path, capsys, monkeypatch):
    def boom(self, *args, **kwargs):
        raise RuntimeError("boom SECRETXYZ")

    monkeypatch.setattr(Workbench, "stream_brief", boom)
    code, out, err, _ = _brief(tmp_path, capsys)
    assert code == 1
    assert "SECRETXYZ" not in out + err and "Traceback" not in out + err


def test_missing_files_are_usage_errors(tmp_path, capsys):
    profile, story = _brief_files(tmp_path)
    db = str(tmp_path / "missing.sqlite")
    missing_profile = str(tmp_path / "nope.json")
    assert main(["brief", "--profile", missing_profile, "--input", story,
                 "--db", db]) == 2
    assert main(["brief", "--profile", profile, "--input",
                 str(tmp_path / "nope.md"), "--db", db]) == 2
    png = tmp_path / "x.png"
    png.write_bytes(b"png")
    assert main(["brief", "--profile", profile, "--input", str(png),
                 "--db", db]) == 2
    assert main(["export", "run_missing", "--format", "md", "--db", db]) == 2
    capsys.readouterr()
