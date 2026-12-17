from contextlib import contextmanager
from datetime import timedelta

import httpx
import psycopg
import pytest
from test_api import NOW, assert_error, brief_payload, install_fakes, parse_sse
from test_api_followed_sources import followed, mock_fetcher, post_sources
from test_ingestion_sources import rss_feed, rss_item
from test_storage_contract import OWNER_A

from veribrief.core.models import Article
from veribrief.services import BriefRequest, Workbench, runtime
from veribrief.services.seed_sources import DEFAULT_SOURCES
from veribrief.storage.memory import MemoryRepository

PRESET = DEFAULT_SOURCES[0].model_copy(update={"id": "3f274e15-2714-4d04-bc72-f8b2ebb544db"})
FOLLOWED = {"kind": PRESET.kind, "locator": PRESET.locator}
STORED_URL = "https://huggingface.co/blog/corpus"
LIVE_URL = "https://huggingface.co/blog/live"
CONTENT = "The RAG benchmark evaluates whether answers cite the original source documents."


def stored_article(url, *, published_at=NOW, fetched_at=NOW):
    return Article(
        id=url.rsplit("/", 1)[1], url=url, title="RAG evaluation", source=PRESET.name,
        source_id=PRESET.id, published_at=published_at, fetched_at=fetched_at, content=CONTENT,
    )


def live_feed(request):
    if request.url.path == "/robots.txt":
        return httpx.Response(404)
    assert request.url.path == "/blog/feed.xml"
    return httpx.Response(200, content=rss_feed(rss_item("RAG evaluation", LIVE_URL, CONTENT)),
                          headers={"Content-Type": "application/rss+xml"})


@pytest.fixture
def corpus(client, monkeypatch):
    class Reader(MemoryRepository):
        def save_run(self, run):
            pytest.fail("Reader scope called save_run")

    repo = Reader(clock=lambda: NOW)
    repo.upsert_source(PRESET)
    monkeypatch.setenv("DATABASE_URL", "fake-dsn")

    @contextmanager
    def connect(dsn, *, scope, clock):
        assert (dsn, scope, clock()) == ("fake-dsn", "reader", NOW)
        yield repo

    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", connect)
    return repo


def test_reader_uses_seeded_corpus_without_fetching_or_saving(client, monkeypatch, corpus):
    corpus.upsert_articles([stored_article(STORED_URL)], retention_hours=720)

    def unexpected_fetcher():
        pytest.fail("A corpus hit opened a live fetcher")

    install_fakes(monkeypatch, fetcher_factory=unexpected_fetcher)
    events = post_sources(client, FOLLOWED)
    assert dict(events)["done"]["status"] == "completed"
    assert [source["url"] for source in dict(events)["result"]["sources"]] == [STORED_URL]
    assert not [data for kind, data in events if kind == "warning" and data["stage"] == "ingest"]


def test_reader_falls_back_when_seeded_corpus_is_expired_or_future(client, monkeypatch, corpus):
    corpus.upsert_articles([stored_article(STORED_URL, fetched_at=NOW - timedelta(hours=720))],
                           retention_hours=720)
    future = stored_article(STORED_URL + "-future", published_at=NOW + timedelta(days=1))
    articles = corpus.articles
    monkeypatch.setattr(corpus, "articles", lambda dataset: [*articles(dataset), future])
    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(live_feed))
    events = post_sources(client, FOLLOWED)
    assert [data["code"] for kind, data in events if kind == "warning" and data["stage"] == "ingest"] == []
    ingest = next(
        data for kind, data in events if kind == "node_finished" and data["node"] == "ingest"
    )
    assert "1 corpus fallback" in ingest["message"]
    assert [source["url"] for source in dict(events)["result"]["sources"]] == [LIVE_URL]


def test_reader_warns_corpus_miss_when_direct_fallback_also_yields_nothing(client, monkeypatch, corpus):
    corpus.upsert_articles([stored_article(STORED_URL, fetched_at=NOW - timedelta(hours=720))],
                           retention_hours=720)

    def failing_feed(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.url.path == "/blog/feed.xml"
        return httpx.Response(500)

    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(failing_feed))
    events = post_sources(client, FOLLOWED)
    codes = [data["code"] for kind, data in events if kind == "warning" and data["stage"] == "ingest"]
    assert "corpus_miss" in codes
    assert dict(events)["error"]["error"]["code"] == "no_articles"


def test_reader_database_query_failure_is_503_before_stream(client, monkeypatch, corpus):
    def unavailable(*args):
        raise psycopg.OperationalError("private storage diagnostic")

    monkeypatch.setattr(corpus, "articles", unavailable)
    install_fakes(monkeypatch)
    response = client.post("/api/briefs/stream", json=brief_payload())
    assert_error(response, 503, "storage_unavailable")
    assert "private storage diagnostic" not in response.text


@pytest.mark.parametrize("paste_only", [False, True])
def test_live_brief_candidates_and_export_only_include_selected_inputs(client, monkeypatch, corpus, paste_only):
    other = DEFAULT_SOURCES[1]
    corpus.upsert_source(other)
    disallowed = stored_article("https://arxiv.org/abs/2601.00001").model_copy(
        update={"source_id": other.id, "source": other.name}
    )
    selected = stored_article(STORED_URL).model_copy(update={"title": "Python release"})
    corpus.upsert_articles([selected, disallowed], retention_hours=720)
    install_fakes(monkeypatch, fetcher_factory=lambda: pytest.fail("Unexpected network fetch"))
    inputs = [{"origin_type": "paste", "text": CONTENT + " A second sentence."}] if paste_only else [
        followed(FOLLOWED)
    ]
    response = client.post("/api/briefs/stream", json=brief_payload(inputs, options={"top_k": 1}))
    result = dict(parse_sse(response.text))["result"]
    assert result["metrics"]["input_articles"] == 1
    assert disallowed.url not in result["export_markdown"]
    assert all(item["url"].startswith("veribrief://paste/") if paste_only else item["url"] == STORED_URL
               for item in result["items"])


def test_user_scope_persists_to_its_owner_repository():
    owner_repo = MemoryRepository(owner_id=OWNER_A, clock=lambda: NOW)
    workbench = Workbench(owner_repo, repository_scope="user", clock=lambda: NOW)
    stream = workbench.stream_brief(BriefRequest.model_validate(brief_payload()), {})
    list(stream)
    run, = owner_repo.list_runs(10)
    assert run.status == "completed"
