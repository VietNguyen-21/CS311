import logging
import sqlite3
from contextlib import contextmanager, nullcontext
from unittest.mock import Mock

import psycopg
import pytest
from test_api import NOW, assert_error

from veribrief.core.models import Source
from veribrief.services import runtime
from veribrief.storage import MemoryRepository, SQLiteRepository
from veribrief.storage.postgres import connection_endpoint

CORPUS = "/api/corpus/stats"
STATUS = "/api/dev/storage/status"
REFRESH = "/api/dev/corpus/refresh"
DSN = "postgresql://db-user-private:db-password-private@pooler.supabase.com:6543/db?application_name=private-query"


def test_public_corpus_uses_memory_and_dev_routes_are_hidden(client, monkeypatch):
    monkeypatch.setattr(runtime, "utcnow", lambda: NOW)
    response = client.get(CORPUS)
    assert response.status_code == 200
    assert response.json() == {
        "storage_backend": "memory", "generated_at": NOW.isoformat().replace("+00:00", "Z"), "sources": [],
    }
    assert_error(client.get(STATUS), 404, "not_found")
    assert_error(client.post(REFRESH, content=b"ignored even when invalid JSON"), 404, "not_found")


def test_local_dev_reports_sqlite_coverage_and_counts(client, monkeypatch, tmp_path):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setattr(runtime, "utcnow", lambda: NOW)
    with SQLiteRepository(tmp_path / "veribrief.sqlite") as repo:
        repo.upsert_source(Source(id="empty", name="Empty feed", kind="arxiv", locator="cs.CL"))
    public = client.get(CORPUS)
    dev = client.get(STATUS)
    assert public.status_code == dev.status_code == 200
    body = dev.json()
    assert body["coverage"] == public.json()
    assert body["coverage"]["storage_backend"] == "sqlite"
    assert body["coverage"]["sources"] == [{
        "source_id": "empty", "name": "Empty feed", "kind": "arxiv", "locator": "cs.CL",
        "article_count": 0, "live_count": 0, "oldest_published_at": None, "latest_published_at": None,
        "expires_at_min": None, "expires_at_max": None, "status": "empty",
    }]
    assert body["tables"] == {"articles": 0, "sources": 1, "runs": 0, "crawl_cache": 0, "feedback": 0, "profiles": 0}
    assert body["deployment"]["db_configured"] is False
    assert body["deployment"]["pooler_port"] is None


@pytest.mark.parametrize("failure", [None, "connect", "coverage", "counts"])
def test_supabase_diagnostics_use_reader_and_mask_deployment(client, monkeypatch, failure):
    repo = MemoryRepository()
    repo.upsert_source(Source(id="shared-source", kind="arxiv", locator="cs.CL", name="arXiv cs.CL"))
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("DATABASE_URL", DSN)
    monkeypatch.setenv("SUPABASE_URL", "https://auth-user:auth-password@ref.supabase.co:443/path?key=private-query")
    secrets = {
        "GEMINI_API_KEY": "gemini-private", "GROQ_API_KEY": "groq-private",
        "OPENAI_API_KEY": "openai-private", "CRON_SECRET": "cron-private",
        "SUPABASE_SERVICE_ROLE_KEY": "service-private",
    }
    for name, value in secrets.items():
        monkeypatch.setenv(name, value)

    def unavailable(*args, **kwargs):
        raise psycopg.OperationalError(f"private driver detail: {DSN}")

    @contextmanager
    def connect(dsn, *, scope, clock):
        assert dsn == DSN and scope == "reader"
        if failure == "connect":
            unavailable()
        yield repo

    if failure in {"coverage", "counts"}:
        monkeypatch.setattr(repo, {"coverage": "corpus_stats", "counts": "table_counts"}[failure], unavailable)
    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", connect)
    public = client.get(CORPUS)
    if failure in {"connect", "coverage"}:
        assert_error(public, 503, "storage_unavailable")
    else:
        assert public.status_code == 200 and public.json()["sources"][0]["source_id"] == "shared-source"
    response = client.get(STATUS)
    assert response.status_code == 200
    for value in (*secrets.values(), "db-user-private", "db-password-private", "private-query",
                  "auth-user", "auth-password", "private driver detail"):
        assert value not in response.text
        assert value not in public.text
    body = response.json()
    assert body["deployment"] == {
        "storage_backend": "supabase", "db_configured": True, "supabase_host": "pooler.supabase.com",
        "pooler_port": 6543, "transaction_pooler": True, "auth_enabled": False,
        "public_supabase_url": "https://ref.supabase.co",
        "server_keys_status": dict.fromkeys(("gemini", "groq", "openai", "cron_secret", "service_role"), "configured"),
    }
    if failure:
        assert body["coverage"] is None and body["tables"] is None and body["storage_status"] == "unavailable"
    else:
        assert body["coverage"]["sources"] == public.json()["sources"]
        assert body["tables"]["sources"] == 1 and "storage_status" not in body


def test_bad_dsn_and_local_storage_failure_leave_masked_diagnostics(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("DATABASE_URL", "postgresql://bad-user:bad-password")
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    monkeypatch.delenv("CRON_SECRET", raising=False)
    response = client.get(STATUS)
    assert response.status_code == 200
    assert "bad-user" not in response.text and "bad-password" not in response.text
    deployment = response.json()["deployment"]
    assert deployment["auth_enabled"] is True
    assert deployment["supabase_host"] is None and deployment["pooler_port"] is None
    assert deployment["server_keys_status"] == dict.fromkeys(deployment["server_keys_status"], "missing")

    monkeypatch.delenv("DATABASE_URL")

    def unavailable(*args, **kwargs):
        raise sqlite3.OperationalError("local storage detail")

    monkeypatch.setattr(runtime, "_dev_repository", unavailable)
    public = client.get(CORPUS)
    assert_error(public, 503, "storage_unavailable")
    response = client.get(STATUS)
    assert response.status_code == 200 and "local storage detail" not in response.text
    assert response.json()["storage_status"] == "unavailable"
    assert response.json()["deployment"]["storage_backend"] == "sqlite"


@pytest.mark.parametrize("separator", ["#", "?"])
@pytest.mark.parametrize("connection_fails", [False, True])
def test_diagnostics_keep_dsn_password_separators_private(client, monkeypatch, caplog, separator, connection_fails):
    username = "synthetic-dsn-user"
    password_suffix = "synthetic-dsn-password"
    password = f"1234{separator}{password_suffix}"
    dsn = f"postgresql://{username}:{password}@db.example:6543/db"
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("DATABASE_URL", dsn)
    monkeypatch.setattr(runtime, "utcnow", lambda: NOW)
    caplog.set_level(logging.DEBUG)

    repository = MemoryRepository()
    repository.upsert_source(Source(id="shared-feed", kind="arxiv", locator="cs.CL", name="arXiv cs.CL"))
    connection = Mock()

    def connect(value, **kwargs):
        assert value == dsn
        if connection_fails:
            logging.getLogger("psycopg").warning("Could not connect using %s", dsn)
            raise psycopg.OperationalError(f"Driver diagnostic: {dsn}")
        return connection

    monkeypatch.setattr(psycopg, "connect", connect)
    monkeypatch.setattr(
        runtime.SupabasePostgresRepository, "corpus_stats", lambda _, now: repository.corpus_stats(now),
    )
    monkeypatch.setattr(runtime.SupabasePostgresRepository, "table_counts", lambda _: repository.table_counts())

    public = client.get(CORPUS)
    response = client.get(STATUS)
    assert response.status_code == 200
    body = response.json()
    assert body["deployment"]["supabase_host"] == "db.example"
    assert body["deployment"]["pooler_port"] == 6543
    if connection_fails:
        assert_error(public, 503, "storage_unavailable")
        assert body["storage_status"] == "unavailable"
    else:
        assert public.status_code == 200
        assert body["coverage"] == public.json()
        assert body["coverage"]["sources"][0]["source_id"] == "shared-feed"
    for value in (username, password, password_suffix):
        assert value not in response.text
        assert value not in public.text
        assert value not in caplog.text


@pytest.mark.parametrize(("dsn", "expected"), [
    ("host=db.example port=6543", ("db.example", 6543)),
    ("postgresql://user:password@[2001:db8::1]:6543/db", ("2001:db8::1", 6543)),
    ("host=db.example,backup.example port=6543", (None, None)),
    ("host=db.example port=6543,5432", (None, None)),
    ("host=db.example hostaddr=192.0.2.1 port=6543", (None, None)),
    ("host=/tmp port=6543", (None, None)),
    ("host=user@db.example port=6543", (None, None)),
    ("host=db.example port=6543x", (None, None)),
    ("host=db.example port=65536", (None, None)),
    ("host=db.example port=0", (None, None)),
    ("host=db.example password='unterminated", (None, None)),
])
def test_connection_endpoint_requires_one_valid_host_and_port(dsn, expected):
    assert connection_endpoint(dsn) == expected


def test_dev_refresh_requires_database(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    assert_error(client.post(REFRESH), 503, "storage_unavailable")


@pytest.mark.parametrize("partial", [False, True])
def test_dev_refresh_reuses_runtime_without_cron_auth_or_body_parsing(client, monkeypatch, partial):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("DATABASE_URL", DSN)
    monkeypatch.setenv("CRON_SECRET", "cron-private")
    result = {"fetched": 2, "inserted": 1, "updated": 1, "purged": 4,
              "errors": [{"source_id": "source", "code": "fetch_failed"}], "errors_count": 1, "duration_ms": 2.0}
    if partial:
        result["partial"] = True
    calls = []

    def fake_refresh():
        calls.append(True)
        return result

    monkeypatch.setattr(runtime, "refresh_shared_corpus", fake_refresh)
    response = client.post(REFRESH, content=b"invalid JSON")
    assert response.status_code == 200 and response.json() == result
    assert calls == [True]


def test_dev_refresh_reports_storage_failure(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("DATABASE_URL", DSN)
    repo = MemoryRepository()
    monkeypatch.setattr(repo, "time_budget", lambda _deadline: nullcontext(), raising=False)

    def unavailable(*_args):
        raise psycopg.OperationalError("private driver detail")

    monkeypatch.setattr(repo, "purge_expired", unavailable)
    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", lambda *args, **kwargs: nullcontext(repo))
    response = client.post(REFRESH)
    assert_error(response, 503, "storage_unavailable")
    assert "private driver detail" not in response.text
