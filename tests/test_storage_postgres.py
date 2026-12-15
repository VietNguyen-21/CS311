import json
import logging
import traceback
from contextlib import contextmanager

import psycopg
import pytest
from test_storage_contract import HOUR, NOW, OWNER_A, PROFILE, article, clock, digest

from veribrief.storage import Repository
from veribrief.storage.postgres import SupabasePostgresRepository

DSN = "postgresql://pool:password-secret@example.org:6543/postgres"
CLAIMS = {"sub": str(OWNER_A), "role": "authenticated", "token": "jwt-secret"}


class FakeConnection:
    def __init__(self):
        self.transactions = []
        self.connect_calls = []
        self.closed = False
        self.result = None
        self.rowcount = 1

    @contextmanager
    def transaction(self):
        statements = []
        self.transactions.append(statements)
        yield

    @contextmanager
    def cursor(self):
        yield self

    def execute(self, sql, params=None):
        sql = " ".join(sql.lower().split())
        self.transactions[-1].append((sql, params))
        self.result = (params[0],) if sql.endswith("returning uid") else None
        return self

    def fetchone(self):
        return self.result

    def fetchall(self):
        return []

    def close(self):
        self.closed = True


@pytest.fixture
def connection(monkeypatch):
    conn = FakeConnection()

    def connect(dsn, **kwargs):
        conn.connect_calls.append((dsn, kwargs))
        return conn

    monkeypatch.setattr(psycopg, "connect", connect)
    return conn


@pytest.mark.parametrize("scope", ["user", "reader", "cron"])
def test_connect_and_role_applied_in_every_transaction(connection, scope):
    options = {"owner_id": OWNER_A, "jwt_claims": CLAIMS} if scope == "user" else {}
    with SupabasePostgresRepository.connect(DSN, scope=scope, clock=clock, **options) as repo:
        assert isinstance(repo, Repository)
        assert all(secret not in repr(repo) for secret in (DSN, "password-secret", "jwt-secret"))
        assert repo.articles("demo") == []
        assert repo.articles("live") == []
    assert connection.connect_calls == [
        (DSN, {"prepare_threshold": None, "sslmode": "require", "connect_timeout": 5})
    ]
    assert connection.closed
    assert len(connection.transactions) == 2
    for dataset, statements in zip(("demo", "live"), connection.transactions, strict=True):
        if scope == "user":
            assert statements[0] == ("set local role authenticated", None)
            sql, params = statements[1]
            assert sql == "select set_config('request.jwt.claims', %s, true)"
            assert json.loads(params[0]) == CLAIMS
            assert "jwt-secret" not in sql
        elif scope == "reader":
            assert statements[0] == ("set local role veribrief_reader", None)
        else:
            assert len(statements) == 1
        assert statements[-1][0].count("%s") == len(statements[-1][1])
        assert dataset in statements[-1][1]


@pytest.mark.parametrize(
    "dsn", [DSN.replace(":6543", ":5432"), DSN.replace(":6543", ""), f"invalid dsn {DSN}"]
)
def test_invalid_dsn_is_rejected_without_echoing_credentials(connection, dsn):
    with pytest.raises(ValueError, match="6543") as error:
        with SupabasePostgresRepository.connect(dsn, scope="reader"):
            pytest.fail("Invalid DSNs must fail before connecting")
    assert dsn not in str(error.value)
    assert "password-secret" not in str(error.value)
    assert error.value.__context__ is None
    assert connection.connect_calls == []


@pytest.mark.parametrize(
    ("scope", "options"),
    [
        ("user", {}),
        ("user", {"owner_id": OWNER_A}),
        ("user", {"owner_id": OWNER_A, "jwt_claims": {"sub": "jwt-secret"}}),
        ("reader", {"owner_id": OWNER_A}),
        ("cron", {"owner_id": OWNER_A}),
    ],
)
def test_scope_validation_precedes_connect(connection, scope, options):
    with pytest.raises(ValueError) as error:
        with SupabasePostgresRepository.connect(DSN, scope=scope, **options):
            pytest.fail("Invalid scopes must fail before connecting")
    assert "jwt-secret" not in str(error.value)
    assert connection.connect_calls == []


@pytest.mark.parametrize(
    ("method", "args"),
    [
        ("upsert_articles", ([], 0)),
        ("purge_expired", (NOW,)),
        ("list_profiles", ()),
        ("upsert_profile", (PROFILE,)),
        ("delete_profile", ("profile",)),
        ("list_sources", ()),
        ("upsert_source", (None,)),
        ("delete_source", ("source",)),
        ("get_crawl", ("not a URL",)),
        ("put_crawl", (None,)),
        ("save_run", (digest("run"),)),
        ("get_run", ("run",)),
        ("list_runs", (0,)),
        ("adlc_metrics", ("invalid", NOW, NOW)),
        ("add_feedback", ("run", "claim", "invalid")),
        ("list_feedback", ("run",)),
    ],
)
def test_reader_rejects_non_article_methods_before_sql(connection, method, args):
    with SupabasePostgresRepository.connect(DSN, scope="reader") as repo:
        with pytest.raises(PermissionError):
            getattr(repo, method)(*args)
    assert connection.transactions == []


def test_article_values_and_run_payload_are_bound_parameters(connection):
    title = "Solar'; drop table articles; --"
    url = "https://example.org/article"
    with SupabasePostgresRepository.connect(DSN, scope="cron", clock=clock) as repo:
        assert (
            repo.upsert_articles(
                [article("private-input", title=title, url=url, metadata={"owner_id": OWNER_A})]
            )
            == 1
        )
        repo.save_run(digest("private-run", decisions=[{"raw": "draft-secret"}]))
    assert len(connection.transactions) == 2
    article_queries, run_queries = connection.transactions
    sql, params = article_queries[-1]
    assert "insert into public.articles" in sql
    assert sql.count("%s") == len(params)
    assert {title, "private-input", url}.issubset(params[:-3])
    assert params[1] is None
    assert all(value.lower() not in sql for value in (title, "private-input", url))
    sql, params = run_queries[-1]
    assert sql.count("%s") == len(params)
    assert "private-run" in params and "private-run" not in sql
    assert params[-1].obj["decisions"] == []


def test_user_feedback_requires_ownership(connection):
    with SupabasePostgresRepository.connect(DSN, scope="user", owner_id=OWNER_A, jwt_claims=CLAIMS) as repo:
        repo.add_feedback("run-id", "claim-id", "correct", "private note")
        connection.rowcount = 0
        with pytest.raises(LookupError):
            repo.add_feedback("other-run", "claim-id", "correct")
    for statements in connection.transactions:
        sql, params = statements[-1]
        assert "where exists (select 1 from public.runs where run_id = %s and owner_id = %s)" in sql
        assert "claim-id" in params and "claim-id" not in sql
        assert str(params[-1]) == str(OWNER_A)


@pytest.mark.parametrize("scope", ["user", "cron"])
def test_purge_is_single_transaction_and_scoped(connection, scope):
    options = {"owner_id": OWNER_A, "jwt_claims": CLAIMS} if scope == "user" else {}
    with SupabasePostgresRepository.connect(DSN, scope=scope, **options) as repo:
        assert repo.purge_expired(NOW) == 1
    [statements] = connection.transactions
    (articles_sql, articles_params), (crawl_sql, crawl_params) = statements[-2:]
    assert "not is_pinned" in articles_sql
    assert "not exists (select 1 from public.collection_articles" in articles_sql
    assert "delete from public.crawl_cache" in crawl_sql
    assert ("owner_id" in articles_sql) == ("owner_id" in crawl_sql) == (scope == "user")
    assert articles_params[0] == crawl_params[0] == NOW


def test_history_keyset_and_metrics_are_in_sql(connection):
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo:
        assert repo.list_runs(3, (NOW, "last-run")) == []
        assert repo.adlc_metrics("prompt_version", NOW, NOW + HOUR) == []
    [(sql, params)] = connection.transactions[0]
    assert "(created_at, run_id) < (%s, %s)" in sql
    assert "order by created_at desc, run_id desc limit %s" in sql
    assert params[-3:] == (NOW, "last-run", 3)
    [(sql, params)] = connection.transactions[1]
    assert "count(*)" in sql and "avg(duration_ms)" in sql and "group by" in sql
    assert NOW in params and NOW + HOUR in params


def test_connection_closes_when_caller_raises(connection):
    with pytest.raises(RuntimeError, match="caller stopped"):
        with SupabasePostgresRepository.connect(DSN, scope="reader"):
            raise RuntimeError("caller stopped")
    assert connection.closed


@pytest.mark.parametrize("operation", ["connect", "execute"])
def test_driver_errors_are_redacted_and_connections_close(monkeypatch, connection, operation, caplog):
    def fail(*args, **kwargs):
        logging.getLogger("psycopg").debug("Connection diagnostic: %s", DSN)
        logging.getLogger("psycopg.transaction").warning("Rollback diagnostic: %s", "jwt-secret")
        raise psycopg.OperationalError(f"{DSN} jwt-secret")

    caplog.set_level(logging.DEBUG, logger="psycopg")
    if operation == "connect":
        monkeypatch.setattr(psycopg, "connect", fail)
    else:
        monkeypatch.setattr(connection, "execute", fail)
    with pytest.raises(psycopg.Error) as error:
        with SupabasePostgresRepository.connect(
            DSN, scope="user", owner_id=OWNER_A, jwt_claims=CLAIMS
        ) as repo:
            repo.articles()
    assert connection.closed == (operation == "execute")
    assert not any(secret in str(error.value) for secret in (DSN, "password-secret", "jwt-secret"))
    assert error.value.__context__ is None
    assert DSN not in "".join(traceback.format_exception(error.value))
    assert "password-secret" not in caplog.text and "jwt-secret" not in caplog.text
    logging.getLogger("psycopg").debug("Unrelated diagnostic")
    assert "Unrelated diagnostic" in caplog.text
