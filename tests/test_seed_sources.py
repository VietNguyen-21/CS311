import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from veribrief.cli.main import main
from veribrief.core.models import Source
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.services.refresh import refresh_corpus
from veribrief.services.seed_sources import DEFAULT_SOURCES, postgres_seed_sql
from veribrief.storage.sqlite import SQLiteRepository

_ROOT = Path(__file__).resolve().parents[1]
_NOW = datetime(2026, 12, 17, 12, tzinfo=UTC)


def test_seed_sources_include_user_presets_and_extended_catalog():
    presets = (_ROOT / "frontend/src/lib/presets.ts").read_text(encoding="utf-8")
    source_presets = presets.split("function createInitialSources()", 1)[1].split("\n}", 1)[0]
    expected_presets = set(re.findall(
        r'name: "([^"]+)",\s*kind: "([^"]+)",\s*locator: "([^"]+)"', source_presets
    ))
    assert len(expected_presets) == 5
    assert expected_presets <= {(s.name, s.kind, s.locator) for s in DEFAULT_SOURCES}
    assert len({(s.kind, s.locator) for s in DEFAULT_SOURCES}) == len(DEFAULT_SOURCES) == 12
    assert {s.locator for s in DEFAULT_SOURCES if s.kind == "arxiv"} == {"cs.CL", "cs.AI", "cs.LG"}
    assert {s.locator for s in DEFAULT_SOURCES if s.kind == "github"} == {
        "langchain-ai/langgraph", "huggingface/transformers", "vllm-project/vllm",
    }
    assert all(s.shared and s.enabled and s.retention_hours == 720 for s in DEFAULT_SOURCES)


def test_migration_matches_catalog_and_grants_only_shared_source_reads():
    sql = (_ROOT / "supabase/migrations/0002_wave2_seed.sql").read_text(encoding="utf-8")
    statements = re.sub(r"^--.*$", "", sql, flags=re.MULTILINE).strip().split(";")
    assert [" ".join(s.split()) for s in statements] == [
        "grant select on public.sources to veribrief_reader",
        "drop policy if exists sources_reader_shared on public.sources",
        "create policy sources_reader_shared on public.sources for select to veribrief_reader "
        "using (owner_id is null)",
        " ".join(postgres_seed_sql().removesuffix(";").split()),
        "",
    ]
    assert postgres_seed_sql().endswith("on conflict do nothing;")


def test_migration_0003_updates_locator_guards_duplicates_and_purges_stale_cache():
    sql = (_ROOT / "supabase/migrations/0003_fix_default_sources.sql").read_text(encoding="utf-8")
    normalized = " ".join(re.sub(r"^--.*$", "", sql, flags=re.MULTILINE).split())
    statements = [part.strip() for part in normalized.removesuffix(";").split(";")]
    old_locator = "https://blog.python.org/feeds/posts/default?alt=rss"
    new_locator = "https://blog.python.org/rss.xml"
    assert statements[0] == "begin" and statements[-1] == "commit"
    shared_replacement = (
        "replacement.owner_id is null and replacement.kind = 'rss' "
        f"and replacement.locator = '{new_locator}'"
    )
    shared_delete = (
        "delete from public.sources as old where old.owner_id is null and old.kind = 'rss' "
        f"and old.locator = '{old_locator}' and exists ( "
        f"select 1 from public.sources as replacement where {shared_replacement} )"
    )
    assert [statement for statement in statements if statement.startswith("delete from public.sources")] == [
        shared_delete,
    ]
    owned_update = (
        f"update public.sources as old set locator = '{new_locator}' "
        f"where old.owner_id is not null and old.kind = 'rss' and old.locator = '{old_locator}' "
        "and not exists ( select 1 from public.sources as replacement "
        f"where replacement.owner_id = old.owner_id and replacement.kind = 'rss' "
        f"and replacement.locator = '{new_locator}' )"
    )
    assert owned_update in statements
    shared_remap = (
        "update public.articles as article "
        "set metadata = jsonb_set(article.metadata, '{source_id}', to_jsonb(replacement.id::text)) "
        "from public.sources as old, public.sources as replacement "
        "where article.owner_id is null and article.metadata->>'source_id' = old.id::text "
        f"and old.owner_id is null and old.kind = 'rss' and old.locator = '{old_locator}' "
        f"and {shared_replacement}"
    )
    assert 0 < statements.index(shared_remap) < statements.index(shared_delete) < len(statements) - 1
    assert " ".join(postgres_seed_sql().split()) in normalized
    assert "delete from public.crawl_cache where url like 'https://export.arxiv.org/%'" in normalized
    assert "or url like 'https://blog.python.org/feeds/%'" in normalized
    assert "or url = 'https://huggingface.co/blog/feed.xml'" in normalized
    assert "create or replace function public.veribrief_table_counts()" in normalized
    assert "security definer set search_path = public" in normalized
    assert (
        "revoke all on function public.veribrief_table_counts() from public, anon, authenticated, service_role;"
        in normalized
    )
    assert "grant execute on function public.veribrief_table_counts() to veribrief_reader" in normalized
    for table in ("articles", "sources", "runs", "crawl_cache", "feedback", "profiles"):
        assert f"(select count(*) from public.{table})" in normalized


def test_seed_cli_is_idempotent_and_preserves_existing_sources(tmp_path, capsys):
    path = tmp_path / "test.sqlite"
    preset = DEFAULT_SOURCES[0]
    existing = Source(
        id="existing-source", kind=preset.kind, locator=preset.locator,
        name="Nguồn của tôi", shared=True, enabled=False, retention_hours=48,
    )
    with SQLiteRepository(path) as repo:
        repo.upsert_source(existing)

    for args in (["seed-sources", "--db", str(path)], ["--db", str(path), "seed-sources"]):
        assert main(args, fetcher_factory=lambda: pytest.fail("Seeding must stay offline")) == 0
        captured = capsys.readouterr()
        assert f"{len(DEFAULT_SOURCES)} nguồn dùng chung" in captured.out and captured.err == ""
        with SQLiteRepository(path) as repo:
            actual = {source.id: source for source in repo.list_sources()}
        assert actual == {source.id: source for source in (*DEFAULT_SOURCES[1:], existing)}


@pytest.mark.parametrize(("locator", "atom"), [
    ("https://blog.google/innovation-and-ai/technology/ai/rss/", False),
    ("https://openai.com/news/rss.xml", False),
    ("https://simonwillison.net/atom/everything/", True),
])
def test_extended_public_feeds_refresh_with_seeded_ttl(tmp_path, locator, atom):
    path = tmp_path / "test.sqlite"
    assert main(["seed-sources", "--db", str(path)]) == 0
    expected = httpx.URL(locator)
    article_url = f"https://{expected.host}/article"
    body = "This article includes enough text for VeriBrief to accept the feed item."
    if atom:
        feed = (
            '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Example</title>'
            f'<link href="{article_url}"/><updated>2026-12-17T10:00:00Z</updated>'
            f"<summary>{body}</summary></entry></feed>"
        )
    else:
        feed = (
            '<rss version="2.0"><channel><item><title>Example</title>'
            f"<link>{article_url}</link><pubDate>Thu, 17 Dec 2026 10:00:00 GMT</pubDate>"
            f"<description>{body}</description></item></channel></rss>"
        )

    def resolve(host):
        assert host == expected.host
        return ["8.8.8.8"]

    requests = []

    def respond(request):
        assert request.url.host == "8.8.8.8"
        assert request.headers["Host"] == expected.host
        requests.append(request.url.raw_path)
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /private\n")
        assert request.url.raw_path == expected.raw_path
        return httpx.Response(
            200, text=feed, headers={"Content-Type": "application/atom+xml" if atom else "application/rss+xml"}
        )

    with SQLiteRepository(path, clock=lambda: _NOW) as repo:
        for source in repo.list_sources():
            if source.locator != locator:
                repo.delete_source(source.id)
        [source] = repo.list_sources()
        with SafeFetcher(transport=httpx.MockTransport(respond), resolver=resolve) as fetcher:
            summary = refresh_corpus(repo, fetcher=fetcher, now=_NOW)
        assert summary["errors"] == [] and summary["inserted"] == 1
        [article] = repo.articles("live")
        assert article.source_id == source.id and article.fetched_at == _NOW
    with closing(sqlite3.connect(path)) as conn:
        [(expires_at,)] = conn.execute("select expires_at from articles").fetchall()
    assert datetime.fromisoformat(expires_at) == article.fetched_at + timedelta(hours=720)
