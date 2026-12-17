import hmac
from contextlib import contextmanager, nullcontext
from datetime import timedelta
from types import SimpleNamespace

import psycopg
import pytest
from test_api import NOW, assert_error
from test_api_followed_sources import mock_fetcher
from test_api_shared_corpus import PRESET, STORED_URL, live_feed, stored_article

from veribrief.core import net
from veribrief.services import refresh, runtime
from veribrief.storage.memory import MemoryRepository

CRON_PATH = "/api/cron/refresh"
AUTH = {"Authorization": "Bearer offline-fixture"}


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer invalid"}, {"Authorization": "Basic x"}])
def test_cron_rejects_bad_auth(client, monkeypatch, headers):
    monkeypatch.setenv("CRON_SECRET", "offline-fixture")
    assert_error(client.get(CRON_PATH, headers=headers), 401, "unauthorized")


def test_cron_requires_configuration(client, monkeypatch):
    monkeypatch.delenv("CRON_SECRET", raising=False)
    assert_error(client.get(CRON_PATH), 503, "cron_unavailable")
    monkeypatch.setenv("CRON_SECRET", "offline-fixture")
    assert_error(client.get(CRON_PATH, headers=AUTH), 503, "storage_unavailable")


@pytest.fixture
def cron_repo(client, monkeypatch):
    repo = MemoryRepository(clock=lambda: NOW)
    monkeypatch.setattr(repo, "time_budget", lambda _deadline: nullcontext(), raising=False)
    repo.upsert_source(PRESET)
    monkeypatch.setenv("CRON_SECRET", "offline-fixture")
    monkeypatch.setenv("DATABASE_URL", "fake-dsn")
    monkeypatch.setattr(runtime, "utcnow", lambda: NOW)
    monkeypatch.setattr(runtime, "SafeFetcher", mock_fetcher(live_feed))

    @contextmanager
    def connect(dsn, *, scope, clock):
        assert (dsn, scope, clock()) == ("fake-dsn", "cron", NOW)
        yield repo

    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", connect)
    return repo


def test_cron_refresh_uses_constant_time_auth_and_cron_scope(client, monkeypatch, cron_repo):
    checked = []
    compare_digest = hmac.compare_digest

    def record(left, right):
        checked.append((left, right))
        return compare_digest(left, right)

    monkeypatch.setattr(hmac, "compare_digest", record)
    response = client.get(CRON_PATH, headers=AUTH)
    assert response.status_code == 200
    assert len(checked) == 1
    result = response.json()
    assert (result["fetched"], result["inserted"], result["updated"], result["purged"]) == (1, 1, 0, 0)
    assert result["errors"] == [] and result["duration_ms"] >= 0
    assert [article.source_id for article in cron_repo.articles("live")] == [PRESET.id]


def test_cron_database_write_failure_is_503(client, monkeypatch, cron_repo):
    def unavailable(*args, **kwargs):
        raise psycopg.OperationalError("private storage diagnostic")

    monkeypatch.setattr(cron_repo, "upsert_articles", unavailable)
    response = client.get(CRON_PATH, headers=AUTH)
    assert_error(response, 503, "storage_unavailable")
    assert "private storage diagnostic" not in response.text


def test_cron_returns_partial_when_budget_expires(client, monkeypatch, cron_repo):
    monkeypatch.setattr(runtime, "_CRON_BUDGET_S", 0)
    response = client.get(CRON_PATH, headers=AUTH)
    assert response.status_code == 200
    assert response.json()["partial"] is True
    assert response.json()["fetched"] == 0
    assert cron_repo.articles() == []


def test_cron_budget_expires_during_fetch_and_still_purges(client, monkeypatch, cron_repo):
    cron_repo.upsert_articles([stored_article(STORED_URL, fetched_at=NOW - timedelta(hours=720))],
                              retention_hours=720)
    elapsed = 0.0
    timer = SimpleNamespace(monotonic=lambda: elapsed)
    for module in (net, refresh, runtime):
        monkeypatch.setattr(module, "time", timer)

    def slow_feed(request):
        nonlocal elapsed
        if request.url.path == "/blog/feed.xml":
            elapsed = runtime._CRON_BUDGET_S - refresh._TTL_RESERVE_S
        return live_feed(request)

    monkeypatch.setattr(runtime, "SafeFetcher", mock_fetcher(slow_feed))
    response = client.get(CRON_PATH, headers=AUTH)
    assert response.status_code == 200
    result = response.json()
    assert (result["partial"], result["fetched"], result["purged"]) == (True, 0, 1)


@pytest.mark.parametrize("blocked_step", ["upsert", "purge"])
def test_cron_bounds_slow_writes_and_cleanup(client, monkeypatch, cron_repo, blocked_step):
    elapsed = 0.0
    deadline = None
    timer = SimpleNamespace(monotonic=lambda: elapsed)
    for module in (net, refresh, runtime):
        monkeypatch.setattr(module, "time", timer)

    @contextmanager
    def time_budget(until):
        nonlocal deadline
        deadline = until
        try:
            yield
        finally:
            deadline = None

    def delay(seconds):
        nonlocal elapsed
        if deadline is not None and elapsed + seconds > deadline:
            elapsed = deadline
            raise TimeoutError
        elapsed += seconds

    def slow_feed(request):
        if request.url.path == "/blog/feed.xml":
            delay(41)
        return live_feed(request)

    upsert_articles = cron_repo.upsert_articles
    purge_expired = cron_repo.purge_expired

    def upsert(*args, **kwargs):
        delay(17 if blocked_step == "upsert" else 0)
        return upsert_articles(*args, **kwargs)

    def purge(now):
        delay(17 if blocked_step == "purge" else 1)
        return purge_expired(now)

    monkeypatch.setattr(cron_repo, "time_budget", time_budget, raising=False)
    monkeypatch.setattr(cron_repo, "upsert_articles", upsert)
    monkeypatch.setattr(cron_repo, "purge_expired", purge)
    monkeypatch.setattr(runtime, "SafeFetcher", mock_fetcher(slow_feed))
    response = client.get(CRON_PATH, headers=AUTH)
    assert response.status_code == 200
    summary = response.json()
    assert summary.get("partial") is True
    assert summary["duration_ms"] <= runtime._CRON_BUDGET_S * 1000
    expected_writes = int(blocked_step != "upsert")
    assert summary["inserted"] == summary["fetched"] == expected_writes
    assert len(cron_repo.articles("live")) == expected_writes
