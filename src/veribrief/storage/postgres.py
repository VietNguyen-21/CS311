"""Supabase Postgres persistence through its transaction pooler."""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from ipaddress import IPv6Address
from threading import get_ident
from typing import Any, Literal
from uuid import UUID

import psycopg
from psycopg.abc import ConnDict
from psycopg.conninfo import conninfo_to_dict
from psycopg.types.json import Jsonb

from veribrief.core.models import DigestRun, Source, utcnow
from veribrief.storage._common import (
    _ARTICLE_ID_CONFLICT,
    _COUNTED_TABLES,
    _SOURCE_ID_CONFLICT,
    public_snapshot,
)
from veribrief.storage._sql import _INSERT_SOURCE, _OWNED, _Execute, _SQLRepository
from veribrief.storage._sql_corpus import ARTICLE_WRITE_FIELDS, insert_articles
from veribrief.storage.base import SourceQuota

_Scope = Literal["user", "reader", "cron"]
_HOST_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
_HOSTNAME = re.compile(rf"{_HOST_LABEL}(?:\.{_HOST_LABEL})*")
_TIMEOUT_SETUP_RESERVE_MS = 750


def _connection_options(dsn: str) -> ConnDict:
    try:
        return conninfo_to_dict(dsn)
    except (psycopg.Error, ValueError):
        return {}


def _postgres_sql(sql: str) -> str:
    # Translate only the fixed query text. Values remain native driver parameters.
    return sql.replace("main.", "public.").replace("?", "%s")


def _article_batch_sql(*, owner_bound: bool) -> str:
    owned = "a.owner_id = cast(? as uuid)" if owner_bound else "a.owner_id is null"
    first_fields = {"uid", "article_id"}
    fields = ", ".join(
        f"first_row.{field}" if field in first_fields else "g.is_pinned" if field == "is_pinned" else f"last_row.{field}"
        for field in ARTICLE_WRITE_FIELDS
    )
    select_rows = """select {fields} from article_groups g
        join incoming first_row on first_row.ordinality = g.first_position
        join incoming last_row on last_row.ordinality = g.last_position
        where {origin_filter} and not exists (select 1 from conflicting_ids)
        order by g.first_position"""
    web = insert_articles("owner_id", select_rows.format(fields=fields, origin_filter="g.origin_type = 'web'"), web=True)
    local = insert_articles(
        "owner_id", select_rows.format(fields=fields, origin_filter="g.origin_type <> 'web'"), web=False,
    )
    # The first row for a new origin claims its ID. Later rows update the content
    # and pin without claiming their own IDs, so those aliases can be reused.
    return f"""with incoming as (
        select *, coalesce(canonical_url, content_hash) as origin_key
        from jsonb_populate_recordset(null::main.articles, cast(? as jsonb)) with ordinality
    ), article_groups as (
        select origin_type, origin_key, min(ordinality) as first_position, max(ordinality) as last_position,
               bool_or(is_pinned) as is_pinned
        from incoming group by origin_type, origin_key
    ), new_ids as (
        select i.article_id, i.origin_type, i.origin_key, i.ordinality
        from article_groups g join incoming i on i.ordinality = g.first_position
        where not exists (
            select 1 from main.articles a where {owned} and (
                (i.origin_type = 'web' and a.origin_type = 'web' and a.canonical_url = i.origin_key)
                or (a.origin_type in ('paste', 'upload') and a.origin_type = i.origin_type
                    and a.content_hash = i.origin_key)
            )
        )
    ), conflicting_ids as (
        select 1 from incoming i
        where exists (
            select 1 from main.articles a where {owned} and a.article_id = i.article_id
                and (a.origin_type, coalesce(a.canonical_url, a.content_hash)) <> (i.origin_type, i.origin_key)
        ) or exists (
            select 1 from new_ids n where n.article_id = i.article_id and n.ordinality < i.ordinality
                and (n.origin_type, n.origin_key) <> (i.origin_type, i.origin_key)
        )
    ), web as ({web}), local_text as ({local}), written as (
        select uid from web union all select uid from local_text
    )
    select case when exists (select 1 from conflicting_ids) then null else count(*) end
    from written join incoming using (uid)"""


def _valid_host(host: str) -> bool:
    if ":" in host and "%" not in host:
        try:
            IPv6Address(host)
        except ValueError:
            return False
        return True
    name = host.removesuffix(".")
    return len(name) <= 253 and _HOSTNAME.fullmatch(name) is not None


def connection_endpoint(dsn: str) -> tuple[str | None, int | None]:
    """Return the explicitly configured single TCP endpoint for diagnostics."""
    options = _connection_options(dsn)
    host, port = options.get("host"), options.get("port")
    if options.get("hostaddr") or not isinstance(host, str) or not _valid_host(host):
        return None, None
    if not isinstance(port, str) or re.fullmatch(r"[0-9]{1,5}", port) is None:
        return None, None
    number = int(port)
    return (host, number) if 1 <= number <= 65535 else (None, None)


@contextmanager
def _driver_errors(message: str) -> Iterator[None]:
    thread = get_ident()

    def filter_diagnostics(_record: logging.LogRecord) -> bool:
        return get_ident() != thread

    # Psycopg may log connection failures or raw server diagnostics. Suppress those
    # records during this call while allowing driver logs from other threads.
    loggers = [logging.getLogger(name) for name in ("psycopg", "psycopg.transaction", "psycopg.waiting")]
    for logger in loggers:
        logger.addFilter(filter_diagnostics)
    try:
        yield
    except psycopg.Error:
        try:
            raise psycopg.OperationalError(message) from None
        except psycopg.OperationalError as sanitized:
            # Discard the original diagnostic even for callers inspecting the exception object.
            sanitized.__context__ = None
            raise
    finally:
        for logger in loggers:
            logger.removeFilter(filter_diagnostics)


class SupabasePostgresRepository(_SQLRepository):
    """Request-scoped repository with transaction-local roles and claims."""

    _feedback_error = LookupError
    _profile_requires_owner = True
    _encode_json = staticmethod(Jsonb)

    def __init__(
        self,
        conn: psycopg.Connection,
        scope: _Scope,
        owner_id: UUID | None,
        claims_json: str | None,
        retention: timedelta | None,
        clock: Callable[[], datetime],
    ):
        super().__init__(owner_id, retention, clock)
        self._conn = conn
        self._scope = scope
        self._claims_json = claims_json
        self._deadline: float | None = None

    @contextmanager
    def time_budget(self, deadline: float) -> Iterator[None]:
        previous = self._deadline
        self._deadline = deadline if previous is None else min(previous, deadline)
        try:
            yield
        finally:
            self._deadline = previous

    def _remaining_ms(self) -> int | None:
        if self._deadline is None:
            return None
        milliseconds = int((self._deadline - time.monotonic()) * 1000)
        if milliseconds <= 0:
            raise TimeoutError("Postgres operation deadline expired")
        return milliseconds

    def _limit_statement(self, cursor: psycopg.Cursor) -> None:
        remaining = self._remaining_ms()
        if remaining is None:
            return
        # Reserve a pooler round trip while preserving at least half of smaller budgets.
        limit = remaining - min(_TIMEOUT_SETUP_RESERVE_MS, remaining // 2)
        # SET can run before SET TRANSACTION without taking a snapshot.
        cursor.execute(f"set local statement_timeout = {limit}; set local lock_timeout = {limit}")
        if (self._remaining_ms() or 0) < limit:
            raise TimeoutError("Postgres operation deadline expired")

    @contextmanager
    def _budget_errors(self) -> Iterator[None]:
        try:
            yield
        except (psycopg.errors.QueryCanceled, psycopg.errors.LockNotAvailable):
            if self._deadline is None:
                raise
            raise TimeoutError("Postgres operation deadline expired") from None

    @classmethod
    @contextmanager
    def connect(
        cls,
        dsn: str,
        *,
        scope: _Scope,
        owner_id: UUID | None = None,
        jwt_claims: dict[str, Any] | None = None,
        retention: timedelta | None = None,
        clock: Callable[[], datetime] = utcnow,
    ) -> Iterator[SupabasePostgresRepository]:
        if _connection_options(dsn).get("port") != "6543":
            raise ValueError("Supabase transaction pooler requires port 6543")
        if scope not in ("user", "reader", "cron"):
            raise ValueError("Invalid Postgres repository scope")
        if scope == "user":
            if owner_id is None or jwt_claims is None or jwt_claims.get("sub") != str(owner_id):
                raise ValueError("User scope requires matching owner and JWT subject")
            claims_json = json.dumps(jwt_claims)
        else:
            if owner_id is not None or jwt_claims is not None:
                raise ValueError("Reader and cron scopes cannot be bound to a user")
            claims_json = None

        with _driver_errors("Could not connect to the Supabase transaction pooler"):
            conn = psycopg.connect(dsn, prepare_threshold=None, sslmode="require", connect_timeout=5)
        try:
            yield cls(conn, scope, owner_id, claims_json, retention, clock)
        finally:
            with _driver_errors("Could not close the Supabase Postgres connection"):
                conn.close()

    def save_run(self, run: DigestRun) -> None:
        with self._transaction(write=True) as execute:
            self._save_run(execute, public_snapshot(run))

    def _write_articles(self, execute: _Execute, rows: Iterable[tuple[bool, tuple]]) -> int:
        rows = list(rows)
        if not rows:
            return 0
        try:
            if self._deadline is None:
                return self._write_unrestricted_articles(rows)
            field_count = len(ARTICLE_WRITE_FIELDS)
            records = [dict(zip(ARTICLE_WRITE_FIELDS, params[:field_count], strict=True)) for _, params in rows]
            for record in records:
                record["metadata"] = record["metadata"].obj
            payload = json.dumps(records, default=datetime.isoformat)
            owner_bound = self._owner_id is not None
            owner_params = (self._owner_id, self._owner_id) if owner_bound else ()
            row = execute(_article_batch_sql(owner_bound=owner_bound), (payload, *owner_params)).fetchone()
            if row is None or row[0] is None:
                raise ValueError(_ARTICLE_ID_CONFLICT)
            return row[0]
        except psycopg.errors.UniqueViolation as error:
            # The database constraint also catches an ID claimed concurrently.
            if error.diag.constraint_name == "articles_owner_article_key":
                raise ValueError(_ARTICLE_ID_CONFLICT) from None
            raise

    def _write_unrestricted_articles(self, rows: list[tuple[bool, tuple]]) -> int:
        origins = {web for web, _ in rows}
        if len(origins) == 1:
            sql = self._article_upsert_sql(origins.pop())
            batch = [params for _, params in rows]
        else:
            # One side of the CTE runs per article, preserving input order and both conflict targets.
            web_sql = self._article_upsert_sql(True, guarded=True)
            local_sql = self._article_upsert_sql(False, guarded=True)
            sql = f"""with web as ({web_sql}), local_text as ({local_sql})
                select uid from web union all select uid from local_text"""
            batch = [(*params, web, *params, not web) for web, params in rows]

        with self._conn.cursor() as cursor:
            cursor.executemany(_postgres_sql(sql), batch, returning=True)
            inserted = 0
            for params in batch:
                inserted += self._article_inserted(cursor.fetchone(), params[0])
                cursor.nextset()
            return inserted

    def table_counts(self) -> dict[str, int]:
        with self._transaction(reader_allowed=True) as execute:
            row = execute("select * from public.veribrief_table_counts()", ()).fetchone()
        if row is None:
            raise psycopg.OperationalError("Storage counts were unavailable")
        return dict(zip(_COUNTED_TABLES, row, strict=True))

    @contextmanager
    def _source_write(self, quota: SourceQuota | None) -> Iterator[_Execute]:
        with self._transaction(write=True, read_committed=quota is not None) as execute:
            if quota:
                # The next statement sees the committed selection of the previous lock holder.
                execute("select pg_advisory_xact_lock(hashtextextended('account-sources:' || ?, 0))", (self._owner_id,))
            yield execute

    def upsert_source(self, source: Source, *, quota: SourceQuota | None = None) -> Source:
        with self._source_write(quota) as execute:
            self._check_source_upsert(execute, source, quota)
            values = self._source_params(source)
            # The primary-key arbiter also checks IDs of rows that RLS hides from SELECT.
            execute("savepoint source_id", ())
            try:
                inserted = execute(
                    f"{_INSERT_SOURCE} values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do nothing", values
                ).rowcount
            except psycopg.errors.UniqueViolation as error:
                if error.diag.constraint_name != "sources_owner_kind_locator_key":
                    raise
                execute("rollback to savepoint source_id", ())
                execute("release savepoint source_id", ())
                source_id = self._save_source_by_locator(execute, source, values)
                return source.model_copy(update={"id": source_id, "shared": self._owner_id is None})
            execute("release savepoint source_id", ())
            if not inserted:
                updated = execute(
                    f"""update main.sources set retention_hours = ?, name = ?, enabled = ?
                        where {_OWNED} and id = ? and kind = ? and locator = ?""",
                    (
                        source.retention_hours,
                        source.name,
                        source.enabled,
                        *self._owner_params,
                        source.id,
                        source.kind,
                        source.locator,
                    ),
                ).rowcount
                if not updated:
                    raise ValueError(_SOURCE_ID_CONFLICT)
            return source.model_copy(update={"shared": self._owner_id is None})

    @contextmanager
    def _transaction(
        self, *, write: bool = False, reader_allowed: bool = False, read_committed: bool = False
    ) -> Iterator[_Execute]:
        if self._scope == "reader" and (write or not reader_allowed):
            raise PermissionError("Reader scope can only read shared corpus data and table counts")
        self._remaining_ms()
        with _driver_errors("Supabase Postgres transaction failed"), self._budget_errors(), self._conn.transaction():
            with self._conn.cursor() as cursor:
                def execute(sql: str, params: tuple | None = None):
                    sql = _postgres_sql(sql)
                    self._limit_statement(cursor)
                    return cursor.execute(sql, params)

                if read_committed:
                    execute("set transaction isolation level read committed")
                if self._scope == "user":
                    execute("set local role authenticated")
                    execute("select set_config('request.jwt.claims', ?, true)", (self._claims_json,))
                elif self._scope == "reader":
                    execute("set local role veribrief_reader")

                yield execute
                self._limit_statement(cursor)

    @staticmethod
    def _time(value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value

    @staticmethod
    def _decode_json(value: Any) -> Any:
        return value

    def _encode_array(self, value: list[str]) -> list[str]:
        return value

    def _decode_array(self, value: list[str]) -> list[str]:
        return value
