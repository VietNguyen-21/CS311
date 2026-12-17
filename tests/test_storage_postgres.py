import json
import logging
import traceback
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Lock
from types import SimpleNamespace

import psycopg
import pytest
from test_storage_contract import (
    HOUR,
    NOW,
    OWNER_A,
    PROFILE,
    SNAPSHOT_URL_CASES,
    article,
    check_snapshot_url_rule,
    clock,
    digest,
    snapshot_run,
)

from veribrief.core.models import Source
from veribrief.ingestion.sources import SourceFetch
from veribrief.services.accounts import PersonalSourceInput, save_personal_source
from veribrief.services.errors import WorkbenchError
from veribrief.services.refresh import refresh_corpus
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
        self.execute_calls = 0
        self.executemany_calls = 0
        self.result_sets = iter(())

    @contextmanager
    def transaction(self):
        statements = []
        self.transactions.append(statements)
        yield

    @contextmanager
    def cursor(self):
        yield self

    def execute(self, sql, params=None):
        self.execute_calls += 1
        sql = " ".join(sql.lower().split())
        self.transactions[-1].append((sql, params))
        self.result = (params[0],) if sql.endswith(("returning uid", "returning id")) else None
        return self

    def executemany(self, sql, batch, *, returning):
        self.executemany_calls += 1
        assert returning
        sql = " ".join(sql.lower().split())
        params = list(batch)
        self.transactions[-1].extend((sql, row) for row in params)
        self.result_sets = iter((row[0],) for row in params)
        self.nextset()

    def nextset(self):
        self.result = next(self.result_sets, None)
        return self.result is not None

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


class TimedConnection(FakeConnection):
    def __init__(self, start, durations):
        super().__init__()
        self.now = start
        self.durations = durations
        self.starts = []
        self.committed = []
        self.settings_delay = 0
        self.limit = float("inf")

    @contextmanager
    def transaction(self):
        with super().transaction():
            self.limit = float("inf")
            yield
            self.run("commit")
            self.committed.extend(self.transactions[-1])

    def run(self, command):
        self.starts.append((command, self.now, self.limit))
        duration = self.durations.get(command, 0)
        self.now += min(duration, self.limit)
        if duration >= self.limit:
            raise psycopg.errors.QueryCanceled()

    def execute(self, sql, params=None):
        result = super().execute(sql, params)
        if sql.startswith("set local statement_timeout"):
            statement, lock = sql.split("; ")
            assert statement.split()[-1] == lock.split()[-1]
            self.limit = int(statement.split()[-1]) / 1000
            self.now += self.settings_delay
        elif "insert into public.articles" in self.transactions[-1][-1][0]:
            self.run("batch")
            if "jsonb_populate_recordset" in sql:
                self.result = (len(json.loads(params[0])),)
        elif sql.startswith("delete"):
            self.run(sql.split()[2])
        return result

    def executemany(self, sql, batch, *, returning):
        # The driver can consume every parameter before the first execution
        # completes. Each command in the queue inherits the same limits.
        batch = list(batch)
        for _ in batch:
            self.run("queued write")
        super().executemany(sql, batch, returning=returning)

    def install(self, monkeypatch):
        monkeypatch.setattr(psycopg, "connect", lambda *_args, **_kwargs: self)
        monkeypatch.setattr("veribrief.storage.postgres.time", SimpleNamespace(monotonic=lambda: self.now))


def test_cron_timed_out_batch_rolls_back_before_cleanup(monkeypatch):
    connection = TimedConnection(1, {"queued write": 22, "batch": 66})
    connection.install(monkeypatch)
    with SupabasePostgresRepository.connect(DSN, scope="cron", clock=clock) as repo:
        with repo.time_budget(43), pytest.raises(TimeoutError, match="deadline expired"):
            repo.upsert_articles([article(f"article-{i}") for i in range(3)])
        assert connection.starts == [("batch", 1, 41.25)]
        assert connection.committed == []
        assert connection.now == 42.25
        with repo.time_budget(45):
            assert repo.purge_expired(NOW) == 1
    assert connection.starts[1:] == [
        ("public.articles", 42.25, 2), ("public.crawl_cache", 42.25, 2), ("commit", 42.25, 2),
    ]


def test_cron_slow_timeout_setup_preserves_cleanup_reserve(monkeypatch):
    connection = TimedConnection(40, {"batch": 10})
    connection.settings_delay = 2.25
    connection.install(monkeypatch)
    monkeypatch.setattr("veribrief.services.refresh.time", SimpleNamespace(monotonic=lambda: connection.now))
    source = Source(id="src-feed", kind="rss", locator="https://example.org/feed", shared=True)
    monkeypatch.setattr(
        "veribrief.services.refresh.fetch_source", lambda *_args, **_kwargs: SourceFetch([article("new")], []),
    )
    execute = connection.execute

    def delay_first_setup(sql, params=None):
        result = execute(sql, params)
        connection.settings_delay = 0
        return result

    monkeypatch.setattr(connection, "execute", delay_first_setup)
    with SupabasePostgresRepository.connect(DSN, scope="cron", clock=clock) as repo:
        monkeypatch.setattr(repo, "list_sources", lambda: [source])
        monkeypatch.setattr(repo, "get_crawls", lambda _urls: {})
        summary = refresh_corpus(repo, fetcher=None, now=NOW, deadline=45, limit_storage=repo.time_budget)

    assert summary["partial"]
    assert (summary["fetched"], summary["inserted"], summary["purged"]) == (0, 0, 1)
    assert [(command, start) for command, start, _ in connection.starts] == [
        ("public.articles", 42.25), ("public.crawl_cache", 42.25), ("commit", 42.25),
    ]
    assert connection.now <= 43


def test_cron_slow_timeout_setup_rejects_second_delete_before_dispatch(monkeypatch):
    connection = TimedConnection(43, {"public.crawl_cache": 10})
    connection.settings_delay = 0.75
    connection.install(monkeypatch)
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo, repo.time_budget(45):
        with pytest.raises(TimeoutError, match="deadline expired"):
            repo.purge_expired(NOW)

    assert [(command, start) for command, start, _ in connection.starts] == [("public.articles", 43.75)]
    assert connection.now == 44.5
    assert connection.committed == []


def test_cron_purge_reapplies_limits_between_deletes(monkeypatch):
    connection = TimedConnection(43, {"public.articles": 1, "public.crawl_cache": 1.8})
    connection.install(monkeypatch)
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo, repo.time_budget(45):
        with pytest.raises(TimeoutError, match="deadline expired"):
            repo.purge_expired(NOW)
    first, second = connection.starts
    assert first == ("public.articles", 43, 1.25)
    assert second == ("public.crawl_cache", 44, 0.5)
    assert connection.now <= 45
    assert connection.committed == []


def test_cron_commit_gets_its_own_shrinking_limit(monkeypatch):
    connection = TimedConnection(43, {"public.articles": 1, "public.crawl_cache": 0.25, "commit": 1})
    connection.install(monkeypatch)
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo, repo.time_budget(45):
        with pytest.raises(TimeoutError, match="deadline expired"):
            repo.purge_expired(NOW)
    assert connection.starts == [
        ("public.articles", 43, 1.25), ("public.crawl_cache", 44, 0.5), ("commit", 44.25, 0.375),
    ]
    assert connection.now == 44.625
    assert connection.committed == []


@pytest.mark.parametrize("mixed", [False, True])
def test_cron_upserts_fifty_articles_in_one_batch(monkeypatch, mixed):
    connection = TimedConnection(10, {"batch": 1})
    connection.install(monkeypatch)
    batch = [
        article(
            f"article-{i}", origin_type="paste" if mixed and i % 2 else "web",
            content=f"Article number {i} has enough content for the minimum length.",
        )
        for i in range(50)
    ]
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo, repo.time_budget(12):
        assert repo.upsert_articles(batch) == 50
    assert connection.starts == [("batch", 10, 1.25), ("commit", 11, 0.5)]
    assert connection.executemany_calls == 0
    [(sql, params)] = [
        (sql, params) for sql, params in connection.committed if "insert into public.articles" in sql
    ]
    assert sql.count("%s") == len(params)
    assert [item["origin_type"] for item in json.loads(params[0])] == [item.origin_type for item in batch]


@pytest.mark.parametrize("expiry", ["before_transaction", "after_timeout_setup"])
def test_cron_rejects_expired_article_batch_before_any_write(connection, monkeypatch, expiry):
    now = 12 if expiry == "before_transaction" else 10
    monkeypatch.setattr("veribrief.storage.postgres.time", SimpleNamespace(monotonic=lambda: now))
    execute = connection.execute

    def setup_then_expire(sql, params=None):
        nonlocal now
        result = execute(sql, params)
        assert "statement_timeout" in sql
        now = 12
        return result

    monkeypatch.setattr(connection, "execute", setup_then_expire)
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo, repo.time_budget(12):
        with pytest.raises(TimeoutError, match="deadline expired"):
            repo.upsert_articles([article("expired")])
    assert connection.execute_calls == (expiry == "after_timeout_setup")
    assert connection.executemany_calls == 0


@pytest.mark.parametrize("cutoff", ["second_delete", "commit"])
@pytest.mark.parametrize("remaining_after_setup", [0, 0.125])
def test_cron_rolls_back_when_setup_leaves_insufficient_time(monkeypatch, cutoff, remaining_after_setup):
    delete_duration = 0.75 if cutoff == "second_delete" else 0.25
    connection = TimedConnection(43, {"public.articles": delete_duration, "public.crawl_cache": 0.25})
    connection.install(monkeypatch)
    settings = 0
    execute = connection.execute

    def delayed_setup(sql, params=None):
        nonlocal settings
        if sql.startswith("set local statement_timeout"):
            settings += 1
            if settings == (2 if cutoff == "second_delete" else 3):
                connection.settings_delay = 45 - connection.now - remaining_after_setup
        return execute(sql, params)

    monkeypatch.setattr(connection, "execute", delayed_setup)
    with SupabasePostgresRepository.connect(DSN, scope="cron") as repo, repo.time_budget(45):
        with pytest.raises(TimeoutError, match="deadline expired"):
            repo.purge_expired(NOW)
    assert [command for command, _, _ in connection.starts] == (
        ["public.articles"] if cutoff == "second_delete" else ["public.articles", "public.crawl_cache"]
    )
    assert connection.now == 45 - remaining_after_setup
    assert connection.committed == []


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
        ("upsert_source", (None,)),
        ("delete_source", ("source",)),
        ("get_crawl", ("not a URL",)),
        ("get_crawls", (["not a URL"],)),
        ("put_crawl", (None,)),
        ("save_run", (digest("run"),)),
        ("get_run", ("run",)),
        ("list_runs", (0,)),
        ("adlc_metrics", ("invalid", NOW, NOW)),
        ("add_feedback", ("run", "claim", "invalid")),
        ("list_feedback", ("run",)),
    ],
)
def test_reader_rejects_methods_outside_shared_corpus_before_sql(connection, method, args):
    with SupabasePostgresRepository.connect(DSN, scope="reader") as repo:
        with pytest.raises(PermissionError):
            getattr(repo, method)(*args)
    assert connection.transactions == []


def test_reader_lists_shared_sources_with_reader_role(connection, monkeypatch):
    source_id = "3f274e15-2714-4d04-bc72-f8b2ebb544db"
    monkeypatch.setattr(connection, "fetchall", lambda: [
        (source_id, "rss", "https://example.org/feed", 720, "Shared feed", True, True),
    ])
    with SupabasePostgresRepository.connect(DSN, scope="reader") as repo:
        source, = repo.list_sources()
    assert (source.id, source.kind, source.locator, source.shared) == (
        source_id, "rss", "https://example.org/feed", True,
    )
    role, (query, params) = connection.transactions[0]
    assert role == ("set local role veribrief_reader", None)
    assert "from public.sources where owner_id is null or owner_id = %s" in query
    assert params == (None,)


def test_reader_coverage_and_table_counts_use_only_the_aggregate_queries(connection, monkeypatch):
    source_id = "3f274e15-2714-4d04-bc72-f8b2ebb544db"
    monkeypatch.setattr(connection, "fetchall", lambda: [
        (source_id, "Shared feed", "rss", "https://example.org/feed", 2, 1, NOW, NOW, None, None),
    ])
    monkeypatch.setattr(connection, "fetchone", lambda: (12, 6, 3, 5, 4, 2))
    with SupabasePostgresRepository.connect(DSN, scope="reader") as repo:
        source, = repo.corpus_stats(NOW)
        assert source.source_id == source_id and source.status == "healthy"
        assert repo.table_counts() == {
            "articles": 12, "sources": 6, "runs": 3, "crawl_cache": 5, "feedback": 4, "profiles": 2,
        }
    [(coverage_role, (query, params)), (counts_role, counts_query)] = connection.transactions
    assert coverage_role == counts_role == ("set local role veribrief_reader", None)
    assert "left join public.articles as a on a.owner_id is null" in query
    assert "from public.sources as s" in query and "where s.owner_id is null" in query
    assert params == (NOW, NOW)
    assert counts_query == ("select * from public.veribrief_table_counts()", ())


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
    assert all(value in params for value in (title, "private-input", url))
    assert params[1] is None
    assert all(value.lower() not in sql for value in (title, "private-input", url))
    sql, params = run_queries[-1]
    assert sql.count("%s") == len(params)
    assert "private-run" in params and "private-run" not in sql
    assert params[-1].obj["decisions"] == []


@pytest.mark.parametrize(("fields", "accepted"), SNAPSHOT_URL_CASES)
def test_save_run_snapshot_url_rule(connection, fields, accepted):
    valid = snapshot_run()
    candidate = snapshot_run(**fields)
    with SupabasePostgresRepository.connect(DSN, scope="cron", clock=clock) as repo:
        repo.save_run(valid)
        check_snapshot_url_rule(repo.save_run, candidate, accepted)
    payloads = [
        params[-1].obj
        for tx in connection.transactions
        for sql, params in tx
        if sql.startswith("insert into public.runs")
    ]
    expected = [valid, candidate] if accepted else [valid]
    assert payloads == [run.model_dump(mode="json") for run in expected]


@pytest.mark.parametrize(("method", "arg"), [("upsert_profile", PROFILE), ("delete_profile", PROFILE.id)])
def test_cron_rejects_profile_writes_before_sql(connection, method, arg):
    with SupabasePostgresRepository.connect(DSN, scope="cron", clock=clock) as repo:
        with pytest.raises(PermissionError, match="owner"):
            getattr(repo, method)(arg)
    assert connection.transactions == []


def test_user_profile_upsert_binds_owner_uuid(connection):
    with SupabasePostgresRepository.connect(
        DSN, scope="user", owner_id=OWNER_A, jwt_claims=CLAIMS, clock=clock
    ) as repo:
        repo.upsert_profile(PROFILE)
    [(role, _), _, (sql, params)] = connection.transactions[0]
    assert role == "set local role authenticated"
    assert "insert into public.profiles (uid, owner_id, id" in sql
    assert str(params[1]) == str(OWNER_A)
    assert params[2] == PROFILE.id


def test_source_identity_conflict_is_reported_with_user_role_in_same_transaction(connection):
    connection.rowcount = 0
    source = Source(id=str(OWNER_A), kind="rss", locator="https://example.org/feed")
    with SupabasePostgresRepository.connect(
        DSN, scope="user", owner_id=OWNER_A, jwt_claims=CLAIMS, clock=clock
    ) as repo:
        with pytest.raises(ValueError, match="^Source IDs must be unique$"):
            repo.upsert_source(source)
    [statements] = connection.transactions
    assert statements[0][0] == "set local role authenticated"
    assert "on conflict (id) do nothing" in statements[3][0]
    sql, params = statements[-1]
    assert sql.startswith("update public.sources")
    assert "and id = %s and kind = %s and locator = %s" in sql
    assert sql.count("%s") == len(params)
    assert params[-3:] == (source.id, source.kind, source.locator)


def test_personal_activation_locks_owner_before_counting_and_writing():
    rows = [(str(OWNER_A), "rss", f"https://example.org/feed/{i}", True) for i in range(4)]
    barrier = Barrier(2, timeout=5)
    owner_lock = Lock()

    class ConcurrentConnection(FakeConnection):
        held = False

        @contextmanager
        def transaction(self):
            try:
                with super().transaction():
                    yield
            finally:
                if self.held:
                    owner_lock.release()

        def execute(self, sql, params=None):
            cursor = super().execute(sql, params)
            if "pg_advisory_xact_lock" in sql:
                assert self.transactions[-1][0][0] == "set transaction isolation level read committed"
                assert "%s" in sql and params == (str(OWNER_A),)
                barrier.wait()
                assert owner_lock.acquire(timeout=5)
                self.held = True
            if "select id, kind, locator, enabled" in sql:
                assert self.held
            if "on conflict (id) do nothing" in sql:
                assert self.held
                rows.append((params[0], params[2], params[3], params[6]))
            return cursor

        def fetchall(self):
            assert self.held
            return list(rows)

    def activate(i):
        connection = ConcurrentConnection()
        repo = SupabasePostgresRepository(connection, "user", OWNER_A, json.dumps(CLAIMS), None, clock)
        source = PersonalSourceInput(kind="rss", locator=f"https://example.org/pending/{i}").to_source()
        try:
            assert save_personal_source(repo, source).enabled
            return 201
        except WorkbenchError as error:
            assert error.code == "source_limit_reached"
            assert not any(sql.startswith("insert") for sql, _ in connection.transactions[0])
            return error.status

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(activate, (1, 2))) == [201, 409]
    assert len(rows) == 5


def test_source_upsert_preserves_existing_id_on_locator_conflict(connection, monkeypatch):
    class LocatorConflict(psycopg.errors.UniqueViolation):
        @property
        def diag(self):
            return SimpleNamespace(constraint_name="sources_owner_kind_locator_key")

    execute = connection.execute

    def conflict(sql, params=None):
        cursor = execute(sql, params)
        if "on conflict (id) do nothing" in sql:
            raise LocatorConflict()
        return cursor

    monkeypatch.setattr(connection, "execute", conflict)
    source = Source(id=str(OWNER_A), kind="rss", locator="https://example.org/feed")
    with SupabasePostgresRepository.connect(
        DSN, scope="user", owner_id=OWNER_A, jwt_claims=CLAIMS, clock=clock
    ) as repo:
        repo.upsert_source(source)
    [statements] = connection.transactions
    assert "on conflict (id) do nothing" in statements[3][0]
    assert statements[4][0] == "rollback to savepoint source_id"
    assert statements[5][0] == "release savepoint source_id"
    sql, params = statements[-1]
    assert "where not exists (select 1 from public.sources" in sql
    assert "on conflict (owner_id, kind, locator) do update set retention_hours" in sql
    assert sql.count("%s") == len(params)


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


def test_adlc_query_preserves_user_scope_and_decodes_aggregates(connection, monkeypatch):
    monkeypatch.setattr(connection, "fetchall", lambda: [("p1", 2, 3, 1, 20.0, 28.0, 2, 0, 1)])
    with SupabasePostgresRepository.connect(DSN, scope="user", owner_id=OWNER_A, jwt_claims=CLAIMS) as repo:
        [metrics] = repo.adlc_metrics("pipeline_version", NOW, NOW + HOUR)

    [statements] = connection.transactions
    assert statements[0] == ("set local role authenticated", None)
    sql, params = statements[-1]
    assert params == (False, str(OWNER_A), False, NOW, NOW + HOUR)
    assert "from public.runs where (owner_id = %s or (owner_id is null and %s))" in sql
    assert "f.run_id = r.run_id and (f.owner_id = r.owner_id" in sql
    assert metrics["supported_ratio"] == 0.75 and metrics["contradicted_ratio"] == 0.25
    assert metrics["p95_latency_ms"] == 28.0
    assert metrics["feedback_ratios"] == {"correct": 2 / 3, "incorrect": 0.0, "unsure": 1 / 3}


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
