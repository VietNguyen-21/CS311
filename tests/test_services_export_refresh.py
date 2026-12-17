from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from veribrief.core.models import (
    Article,
    CrawlEntry,
    Evidence,
    Profile,
    Source,
    Trace,
)
from veribrief.core.text import sentences
from veribrief.ingestion.fetcher import FetchResult, SafeFetcher
from veribrief.ingestion.sources import SourceFetch, source_url
from veribrief.services import BriefRequest, Workbench, WorkbenchError
from veribrief.services.dto import BriefResult, ClaimView, DigestItemView, SourceView
from veribrief.services.export import export_json, export_markdown
from veribrief.services.refresh import refresh_corpus
from veribrief.services.seed_sources import DEFAULT_SOURCES, seed_default_sources
from veribrief.storage.memory import MemoryRepository
from veribrief.storage.sqlite import SQLiteRepository

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
WEB_URL = "https://example.com/story"
QUOTE = "RAG evaluation measures whether output is grounded in a source."


def _evidence(**overrides):
    values = {"article_id": "a_web", "sentence_id": 0, "quote": QUOTE, "url": WEB_URL}
    return Evidence(**{**values, **overrides})


def _claim(cid, text, *, published=True, verdict="supported", evidence=None):
    return ClaimView(
        id=cid,
        text=text,
        verdict=verdict,
        confidence=0.9,
        reason="checked",
        evidence=[_evidence()] if evidence is None else evidence,
        verifier="local",
        published=published,
    )


def _item(iid, title, *, url=WEB_URL, source="example.com", claims=(), contradicted=(), status="source_checked"):
    return DigestItemView(
        id=iid,
        title=title,
        article_ids=["a_web"],
        url=url,
        source=source,
        published_at=NOW,
        content_kind="full_text",
        rank_score=1.0,
        ranking_reason="match",
        summary="summary draft text should not be exported",
        claims=list(claims),
        contradicted_claims=list(contradicted),
        match_tier="in_profile",
        matched_keywords=["RAG"],
        background=[],
        what_changed="",
        translation="",
        status=status,
    )


def _result(items, *, traces=()):
    return BriefResult(
        run_id="run_export123",
        created_at=NOW,
        status="completed",
        verified=all(item.status != "unverified" for item in items),
        run_mode="local",
        backend="local",
        verification_backend="local",
        profile=Profile(id="p_1", name="My brief", interests=["RAG evaluation"]),
        items=list(items),
        sources=[
            SourceView(
                article_id="a_web",
                title="Web story",
                url=WEB_URL,
                source="example.com",
                origin_type="web",
                published_at=NOW,
                content_kind="full_text",
                source_sentences=[],
                source_expired=False,
            )
        ],
        warnings=[],
        metrics={"duration_ms": 1.0},
        trace=list(traces),
    )


def _published_with_unpublished_and_contradicted():
    published = _claim("cl_pub", "Published claim text.", published=True)
    unpublished = ClaimView(
        id="cl_unpub",
        text="Unpublished claim text.",
        verdict="unclear",
        evidence=[_evidence()],
        published=False,
    )
    contradicted = _claim(
        "cl_contra", "Contradicted claim text.", published=False, verdict="contradicted"
    )
    trace = Trace(stage="llm", status="ok", message="trace-secret-message", duration_ms=1.0, timestamp=NOW)
    return _result(
        [_item("item_1", "Web story", claims=[published, unpublished], contradicted=[contradicted])],
        traces=[trace],
    )


def test_markdown_only_published_claims_with_citations():
    result = _published_with_unpublished_and_contradicted()
    md = export_markdown(result)
    assert "run_export123" in md
    assert "Web story" in md
    assert "Published claim text." in md
    assert "a_web" in md
    assert "sentence_id: 0" in md or "sentence_id 0" in md or "sentence 0" in md
    assert QUOTE in md
    assert WEB_URL in md
    assert "Unpublished claim text." not in md
    assert "Contradicted claim text." not in md
    assert "trace-secret-message" not in md
    assert "summary draft text should not be exported" not in md
    assert "initial_claims" not in md


def test_export_json_filters_claims_empties_contradicted_and_removes_trace():
    result = _published_with_unpublished_and_contradicted()
    data = export_json(result)
    (item,) = data["items"]
    assert [claim["id"] for claim in item["claims"]] == ["cl_pub"]
    assert item["claims"][0]["published"] is True
    assert item["contradicted_claims"] == []
    assert "trace" not in data
    dumped = json.dumps(data)
    assert "Unpublished claim text." not in dumped
    assert "Contradicted claim text." not in dumped
    assert "trace-secret-message" not in dumped


def test_withheld_item_listed_without_text():
    published = _claim("cl_pub", "Published claim text.", published=True)
    withheld_claim = _claim("cl_withheld", "Withheld claim secret text.", published=False, verdict="unclear")
    result = _result(
        [
            _item("item_1", "Kept story", claims=[published]),
            _item("item_2", "Withheld story", claims=[withheld_claim], status="withheld"),
        ]
    )
    md = export_markdown(result)
    assert "withheld" in md
    assert "Withheld story" in md
    assert "Withheld claim secret text." not in md
    data = export_json(result)
    assert data["items"][1]["claims"] == []


def test_veribrief_url_is_plain_label_not_a_link():
    paste_url = "veribrief://paste/a_paste"
    evidence = _evidence(article_id="a_paste", quote=QUOTE, url=paste_url)
    claim = _claim("cl_paste", "Pasted published claim.", published=True, evidence=[evidence])
    result = _result(
        [_item("item_1", "Pasted story", url=paste_url, source="Pasted text", claims=[claim])]
    )
    md = export_markdown(result)
    assert "Pasted published claim." in md
    assert "Pasted text" in md
    assert "veribrief://" not in md
    assert "](veribrief://" not in md
    assert "<veribrief://" not in md


def test_markdown_injection_in_titles_quotes_and_claims_is_escaped():
    evil_quote = "[click](https://evil.example) <script>alert(1)</script>"
    evidence = _evidence(quote=evil_quote)
    claim = _claim("cl_evil", "Claim [x](javascript:alert(1)) here.", published=True, evidence=[evidence])
    title = "[click](https://evil.example) <script>alert(1)</script>\n## Injected heading"
    result = _result([_item("item_1", title, claims=[claim])])
    md = export_markdown(result)
    assert "[click](https://evil.example)" not in md
    assert "](javascript:" not in md
    assert "<script>" not in md
    assert "\n## Injected heading" not in md
    assert r"\[click\]" in md
    assert r"\<script\>" in md


@pytest.mark.parametrize("status,claims", [("unverified", []), ("unverified", ["unpublished"])])
def test_export_unverified_raises(status, claims):
    item_claims = []
    if claims:
        item_claims = [_claim("cl_unpub", "Unverified claim.", published=False, verdict="unclear")]
    result = _result([_item("item_1", "Story", claims=item_claims, status=status)])
    with pytest.raises(WorkbenchError) as md_error:
        export_markdown(result)
    assert (md_error.value.code, md_error.value.status) == ("export_unverified", 409)
    with pytest.raises(WorkbenchError) as json_error:
        export_json(result)
    assert (json_error.value.code, json_error.value.status) == ("export_unverified", 409)


def test_verified_run_with_no_published_claims_still_exports():
    unpublished = _claim("cl_unpub", "Unpublished claim text.", published=False, verdict="unclear")
    result = _result([_item("item_1", "Story", claims=[unpublished], status="source_checked")])
    md = export_markdown(result)
    assert "withheld" in md
    assert "Unpublished claim text." not in md
    assert export_json(result)["items"][0]["claims"] == []


def _decode(frame):
    lines = frame.splitlines()
    data = next(line.removeprefix("data: ") for line in lines if line.startswith("data: "))
    return json.loads(data)


def test_brief_result_export_markdown_matches_exporter_and_empty_when_unverified():
    story = QUOTE + " The benchmark tests citations."
    request = BriefRequest.model_validate(
        {
            "profile": {"interests": ["RAG evaluation"]},
            "inputs": [{"origin_type": "paste", "text": story}],
            "options": {},
        }
    )
    wb = Workbench(clock=lambda: NOW)
    frames = list(wb.stream_brief(request, {}))
    result_payload = next(_decode(frame) for frame in frames if "event: result" in frame)
    result = BriefResult.model_validate(
        {k: v for k, v in result_payload.items() if k not in {"seq", "ts"}}
    )
    assert result.export_markdown
    assert result.export_markdown == export_markdown(result)

    dev_request = BriefRequest.model_validate(
        {
            "profile": {"interests": ["RAG evaluation"]},
            "inputs": [{"origin_type": "paste", "text": story}],
            "options": {"verify": False},
        }
    )
    dev_wb = Workbench(clock=lambda: NOW, dev_mode=True)
    dev_frames = list(dev_wb.stream_brief(dev_request, {}))
    dev_payload = next(_decode(frame) for frame in dev_frames if "event: result" in frame)
    dev_result = BriefResult.model_validate(
        {k: v for k, v in dev_payload.items() if k not in {"seq", "ts"}}
    )
    assert dev_result.export_markdown == ""
    with pytest.raises(WorkbenchError):
        export_markdown(dev_result)


# --- refresh ---------------------------------------------------------------

BODY = (
    "Researchers released a detailed report on evaluation methods today. "
    "The findings were reviewed by several independent teams."
)
RSS_DATE = "Tue, 15 Dec 2026 07:00:00 GMT"


def _rss(*items):
    body = "".join(
        f"<item><title>{title}</title><link>{link}</link>"
        f"<description><![CDATA[{BODY}]]></description><pubDate>{RSS_DATE}</pubDate></item>"
        for title, link in items
    )
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>D</title>{body}</channel></rss>'
    ).encode()


FEED_A = _rss(("A one", "https://news.example/a1"), ("A two", "https://news.example/a2"))
FEED_B = _rss(("B one", "https://news.example/b1"),)


def _handler_factory(*, conditional=False, bad=False):
    calls = []

    def route(request):
        # SafeFetcher pins the URL host to a resolved IP; the real host is in Host.
        host = request.headers.get("Host") or request.url.host
        calls.append((host, request.url.path, request.headers.get("If-None-Match")))
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if bad and host == "bad.example":
            return httpx.Response(500)
        if conditional and request.headers.get("If-None-Match") in {'"a1"', '"b1"'}:
            etag = '"a2"' if host == "a.example" else '"b2"'
            return httpx.Response(304, headers={"ETag": etag})
        if host == "a.example":
            return httpx.Response(
                200, content=FEED_A, headers={"Content-Type": "application/rss+xml", "ETag": '"a1"'}
            )
        if host == "b.example":
            return httpx.Response(
                200, content=FEED_B, headers={"Content-Type": "application/rss+xml", "ETag": '"b1"'}
            )
        if host == "bad.example":
            return httpx.Response(500)
        return httpx.Response(404)

    return route, calls


def _fetcher(handler):
    return SafeFetcher(transport=httpx.MockTransport(handler), resolver=lambda _host: ["8.8.8.8"])


def _source(sid, host, *, retention=None, shared=True, enabled=True):
    return Source(
        id=sid,
        kind="rss",
        locator=f"https://{host}/feed.xml",
        retention_hours=retention,
        enabled=enabled,
        shared=shared,
    )


def test_refresh_success_counts_crawl_and_retention_memory():
    repo = MemoryRepository(clock=lambda: NOW)
    repo.upsert_source(_source("src-a", "a.example", retention=2))
    repo.upsert_source(_source("src-b", "b.example", retention=48))
    handler, _calls = _handler_factory()
    with _fetcher(handler) as fetcher:
        summary = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert set(summary) == {
        "fetched",
        "inserted",
        "updated",
        "purged",
        "errors",
        "errors_count",
        "duration_ms",
    }
    assert (summary["fetched"], summary["inserted"], summary["updated"]) == (3, 3, 0)
    assert summary["purged"] == 0
    assert summary["errors"] == [] and summary["errors_count"] == 0
    assert isinstance(summary["duration_ms"], (int, float)) and summary["duration_ms"] >= 0
    assert len(repo.articles()) == 3
    entry = repo.get_crawl("https://a.example/feed.xml")
    assert entry is not None and entry.etag == '"a1"'

    # Per-source retention: A expires after 2h, B after 48h; pinned survives.
    later = NOW + timedelta(hours=3)
    summary2 = refresh_corpus(repo, fetcher=_fetcher(_handler_factory()[0]), now=later, purge_only=True)
    assert summary2["purged"] == 2
    assert [article.title for article in repo.articles()] == ["B one"]


@pytest.mark.parametrize("already_cached", [False, True])
def test_two_partial_refreshes_cover_all_shared_sources(monkeypatch, already_cached):
    now = NOW
    repo = MemoryRepository(clock=lambda: now)
    assert seed_default_sources(repo) == 12
    if already_cached:
        for index, source in enumerate(DEFAULT_SOURCES):
            repo.put_crawl(CrawlEntry(
                url=source_url(source), status_code=200, fetched_at=NOW - timedelta(hours=index + 1),
                expires_at=NOW + timedelta(days=3),
            ))

    elapsed = 0.0
    processed = []

    def fetch_source(_fetcher, source, *, now, deadline, **_kwargs):
        nonlocal elapsed
        assert deadline == 43.0
        elapsed = min(elapsed + 7, deadline)
        if elapsed == deadline:
            raise TimeoutError
        processed.append(source.id)
        return SourceFetch([Article(
            id=source.id, url=f"https://example.org/{source.id}", title=source.name, source=source.name,
            published_at=now, fetched_at=now, content=BODY, source_id=source.id,
        )], [])

    reads = []
    get_crawls = repo.get_crawls

    def read_crawls(urls):
        reads.append(urls)
        return get_crawls(urls)

    monkeypatch.setattr(repo, "get_crawls", read_crawls)
    monkeypatch.setattr("veribrief.services.refresh.fetch_source", fetch_source)
    monkeypatch.setattr("veribrief.services.refresh.time", SimpleNamespace(monotonic=lambda: elapsed))
    for _ in range(2):
        elapsed = 0.0
        result = refresh_corpus(repo, fetcher=_ExplodingFetcher(), now=now, deadline=45.0)
        assert result["partial"] is True
        assert result["fetched"] == result["inserted"] == 6
        now += timedelta(hours=1)

    expected = [source.id for source in DEFAULT_SOURCES]
    assert processed == (expected[::-1] if already_cached else expected)
    assert reads == [[source_url(source) for source in DEFAULT_SOURCES]] * 2
    assert {article.source_id for article in repo.articles()} == set(expected)


def test_refresh_conditional_304_keeps_articles_and_updates_validators():
    repo = MemoryRepository(clock=lambda: NOW)
    repo.upsert_source(_source("src-a", "a.example", retention=24))
    handler, _ = _handler_factory()
    with _fetcher(handler) as fetcher:
        first = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert first["fetched"] == 2

    conditional_handler, calls = _handler_factory(conditional=True)
    with _fetcher(conditional_handler) as fetcher:
        second = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert (second["fetched"], second["inserted"], second["updated"]) == (0, 0, 0)
    assert second["errors"] == []
    assert len(repo.articles()) == 2
    assert repo.get_crawl("https://a.example/feed.xml").etag == '"a2"'
    assert any(host == "a.example" and inm == '"a1"' for host, _, inm in calls)


def test_refresh_drops_validators_when_article_retention_expires():
    now = NOW
    repo = MemoryRepository(clock=lambda: now)
    repo.upsert_source(_source("src-a", "a.example", retention=24))
    handler, _ = _handler_factory()
    with _fetcher(handler) as fetcher:
        refresh_corpus(repo, fetcher=fetcher, now=now)
    conditional_handler, calls = _handler_factory(conditional=True)
    now = NOW + timedelta(hours=12)
    with _fetcher(conditional_handler) as fetcher:
        assert refresh_corpus(repo, fetcher=fetcher, now=now)["fetched"] == 0
    now = NOW + timedelta(hours=24)
    with _fetcher(conditional_handler) as fetcher:
        assert refresh_corpus(repo, fetcher=fetcher, now=now)["fetched"] == 2
    assert calls[-1][1] == "/feed.xml" and calls[-1][2] is None
    assert len(repo.articles()) == 2


class _ExplodingFetcher:
    def fetch(self, *args, **kwargs):
        raise AssertionError("fetcher must not be called")


def test_refresh_purge_only_skips_fetch_and_keeps_pinned():
    repo = MemoryRepository(clock=lambda: NOW)

    def article(aid, *, pinned=False, fetched_at):
        return Article(
            id=aid,
            url=f"https://example.com/{aid}",
            title=aid,
            source="example.com",
            published_at=NOW - timedelta(days=1),
            fetched_at=fetched_at,
            content=BODY + " Extra sentence for length.",
            is_pinned=pinned,
        )

    repo.upsert_articles([article("a_expired", fetched_at=NOW - timedelta(hours=5))], retention_hours=1)
    repo.upsert_articles([article("a_pinned", pinned=True, fetched_at=NOW - timedelta(hours=5))], retention_hours=1)
    repo.upsert_articles([article("a_fresh", fetched_at=NOW - timedelta(hours=5))], retention_hours=72)
    # Pre-seed a crawl entry that is already expired; purge deletes it uncounted.
    repo.put_crawl(
        CrawlEntry(
            url="https://a.example/feed.xml",
            status_code=200,
            etag='"old"',
            fetched_at=NOW - timedelta(hours=2),
            expires_at=NOW - timedelta(hours=1),
        )
    )
    summary = refresh_corpus(repo, fetcher=_ExplodingFetcher(), now=NOW, purge_only=True)
    assert summary["fetched"] == summary["inserted"] == summary["updated"] == 0
    assert summary["purged"] == 1
    assert summary["errors"] == [] and summary["errors_count"] == 0
    assert {article.id for article in repo.articles()} == {"a_pinned", "a_fresh"}
    assert repo.get_crawl("https://a.example/feed.xml") is None


def test_refresh_failing_source_becomes_one_error_and_others_continue():
    repo = MemoryRepository(clock=lambda: NOW)
    repo.upsert_source(_source("src-good", "a.example"))
    repo.upsert_source(_source("src-bad", "bad.example"))
    handler, _ = _handler_factory(bad=True)
    with _fetcher(handler) as fetcher:
        summary = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert (summary["fetched"], summary["inserted"], summary["updated"]) == (2, 2, 0)
    assert summary["errors"] == [{"source_id": "src-bad", "code": "fetch_failed"}]
    assert summary["errors_count"] == 1
    assert "bad.example" not in json.dumps(summary["errors"])
    assert len(repo.articles()) == 2


class _FakeFetcher:
    def fetch(self, url, *, etag=None, last_modified=None, accept="*/*", respect_robots=None):
        if "bad.example" in url:
            raise RuntimeError("boom https://secret.example/feed.xml token=abc")
        return FetchResult(
            url=url,
            status_code=200,
            content=FEED_B,
            content_type="application/rss+xml",
            etag='"fake"',
            last_modified=None,
            not_modified=False,
        )


def test_refresh_exception_from_fetcher_is_one_sanitized_error():
    repo = MemoryRepository(clock=lambda: NOW)
    repo.upsert_source(_source("src-good", "a.example"))
    repo.upsert_source(_source("src-bad", "bad.example"))
    summary = refresh_corpus(repo, fetcher=_FakeFetcher(), now=NOW)
    assert summary["fetched"] == 1 and summary["inserted"] == 1
    assert summary["errors"] == [{"source_id": "src-bad", "code": "fetch_failed"}]
    assert "secret" not in json.dumps(summary)
    assert "token" not in json.dumps(summary)


def test_refresh_skips_owned_and_disabled_sources(tmp_path):
    path = tmp_path / "corpus.db"
    handler, calls = _handler_factory()
    with SQLiteRepository(path, clock=lambda: NOW) as system_repo:
        system_repo.upsert_source(_source("src-shared", "a.example"))
        system_repo.upsert_source(_source("src-disabled", "b.example", enabled=False))
    owner_id = uuid4()
    with SQLiteRepository(path, owner_id=owner_id, clock=lambda: NOW) as owner_repo:
        owner_repo.upsert_source(_source("src-owned", "bad.example", shared=False))
        with _fetcher(handler) as fetcher:
            summary = refresh_corpus(owner_repo, fetcher=fetcher, now=NOW)
    fetched_hosts = {host for host, _, _ in calls if _ != "/robots.txt"}
    assert fetched_hosts == {"a.example"}
    assert summary["fetched"] == 2
    assert summary["errors"] == []


def test_refresh_sqlite_retention_sets_expires_at(tmp_path):
    path = tmp_path / "corpus.db"
    handler, _ = _handler_factory()
    with SQLiteRepository(path, clock=lambda: NOW) as repo:
        repo.upsert_source(_source("src-a", "a.example", retention=3))
        with _fetcher(handler) as fetcher:
            summary = refresh_corpus(repo, fetcher=fetcher, now=NOW)
        assert (summary["fetched"], summary["inserted"]) == (2, 2)
        assert len(repo.articles()) == 2
    conn = sqlite3.connect(path)
    try:
        rows = conn.execute("select title, expires_at from articles order by title").fetchall()
    finally:
        conn.close()
    assert [title for title, _ in rows] == ["A one", "A two"]
    assert all(expires.startswith("2026-12-16T15:00:00") for _, expires in rows)
    assert all(starts for starts in sentences(BODY))


def test_refresh_sqlite_second_run_updates_not_inserts(tmp_path):
    path = tmp_path / "corpus.db"
    handler, _ = _handler_factory()
    with SQLiteRepository(path, clock=lambda: NOW) as repo:
        repo.upsert_source(_source("src-a", "a.example", retention=3))
        with _fetcher(handler) as fetcher:
            first = refresh_corpus(repo, fetcher=fetcher, now=NOW)
            second = refresh_corpus(repo, fetcher=fetcher, now=NOW)
    assert (first["fetched"], first["inserted"], first["updated"]) == (2, 2, 0)
    assert (second["fetched"], second["inserted"], second["updated"]) == (2, 0, 2)


def test_refresh_sqlite_isolates_invalid_cached_validator_and_purges(tmp_path):
    path = tmp_path / "corpus.db"
    valid_source = _source("src-good", "b.example")
    invalid_source = _source("src-bad", "bad.example")
    bad_url = source_url(invalid_source)
    handler, calls = _handler_factory()
    with SQLiteRepository(path, clock=lambda: NOW) as repo:
        repo.upsert_source(valid_source)
        repo.upsert_source(invalid_source)
        repo.put_crawl(CrawlEntry(url=bad_url, status_code=200, fetched_at=NOW, expires_at=NOW + timedelta(hours=1)))
        repo.upsert_articles([
            Article(
                id="expired", title="Expired", source="Old feed", url="https://old.example/expired",
                published_at=NOW - timedelta(hours=3), fetched_at=NOW - timedelta(hours=2), content=BODY,
            ),
        ], retention_hours=1)
        with sqlite3.connect(path) as conn:
            conn.execute("update crawl_cache set fetched_at = ? where url = ?", ("2026-10-14 00:00:00", bad_url))
        with _fetcher(handler) as fetcher:
            summary = refresh_corpus(repo, fetcher=fetcher, now=NOW)
        assert (summary["fetched"], summary["inserted"], summary["updated"], summary["purged"]) == (1, 1, 0, 1)
        assert summary["errors_count"] == 1
        assert summary["errors"] == [{"source_id": invalid_source.id, "code": "fetch_failed"}]
        assert [(host, url) for host, url, _ in calls] == [("b.example", "/feed.xml")]
        assert [article.title for article in repo.articles()] == ["B one"]


def test_refresh_skips_nul_bearing_rss_page_and_continues_to_cleanup(tmp_path):
    feed = FEED_A.replace(
        f"<description><![CDATA[{BODY}]]></description>".encode(), b"", 1,
    )
    handler, _ = _handler_factory()
    paths = []

    def route(request):
        path = request.url.path
        paths.append((request.headers["Host"], path))
        if path == "/a1":
            before, after = BODY.split(". ", 1)
            return httpx.Response(
                200, text=f"<article>{before}.\x00 {after}</article>", headers={"Content-Type": "text/html"},
            )
        if request.headers["Host"] == "a.example":
            return httpx.Response(200, content=feed, headers={"Content-Type": "application/rss+xml"})
        return handler(request)

    with SQLiteRepository(tmp_path / "corpus.db", clock=lambda: NOW) as repo:
        repo.upsert_source(_source("src-a", "a.example"))
        repo.upsert_source(_source("src-b", "b.example"))
        repo.upsert_articles([
            Article(
                id="expired", title="Expired", source="Old feed", url="https://old.example/expired",
                published_at=NOW - timedelta(hours=3), fetched_at=NOW - timedelta(hours=2), content=BODY,
            ),
        ], retention_hours=1)
        with _fetcher(route) as fetcher:
            summary = refresh_corpus(repo, fetcher=fetcher, now=NOW)
        assert {article.title for article in repo.articles()} == {"A two", "B one"}
    assert (summary["fetched"], summary["inserted"], summary["purged"]) == (2, 2, 1)
    assert summary["errors"] == []
    assert paths == [
        ("a.example", "/feed.xml"), ("news.example", "/robots.txt"),
        ("news.example", "/a1"), ("b.example", "/feed.xml"),
    ]
