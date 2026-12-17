"""Local SQLite persistence for CLI and development."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from os import PathLike
from threading import Lock
from uuid import UUID

from veribrief.core.models import DigestRun, utcnow
from veribrief.storage._common import _COUNTED_TABLES, public_snapshot
from veribrief.storage._sql import _Execute, _SQLRepository

_SCHEMA = """
begin;
create table if not exists profiles (
    uid text primary key not null,
    owner_id text,
    id text not null,
    name text not null check (length(name) between 1 and 100),
    interests text not null,
    excluded_topics text not null default '[]',
    description text not null default '',
    filters text not null default '{}',
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now')),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now'))
);
create unique index if not exists profiles_owner_id_key on profiles (coalesce(owner_id, ''), id);

create table if not exists sources (
    id text primary key not null,
    owner_id text,
    kind text not null check (kind in ('rss', 'github', 'arxiv', 'web')),
    locator text not null check (length(locator) between 1 and 2048),
    retention_hours integer check (retention_hours > 0),
    name text not null default '',
    enabled boolean not null default true,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now'))
);
create unique index if not exists sources_owner_kind_locator_key
    on sources (coalesce(owner_id, ''), kind, locator);

create table if not exists articles (
    uid text primary key not null,
    owner_id text,
    article_id text not null,
    origin_type text not null default 'web' check (origin_type in ('upload', 'paste', 'web')),
    url text not null,
    canonical_url text,
    content_hash text not null,
    title text not null check (length(title) >= 1),
    source text not null,
    published_at text not null,
    fetched_at text not null,
    content text not null check (length(content) >= 30),
    content_kind text not null default 'full_text'
        check (content_kind in ('full_text', 'abstract', 'feed_summary', 'release_notes', 'demo')),
    is_demo boolean not null default false,
    dataset text not null check (dataset = case when is_demo then 'demo' else 'live' end),
    metadata text not null default '{}',
    expires_at text,
    is_pinned boolean not null default false,
    constraint articles_web_url check ((origin_type = 'web') = (canonical_url is not null)),
    constraint articles_web_http check (origin_type <> 'web' or url like 'http://%' or url like 'https://%'),
    constraint articles_synthetic_url check (origin_type = 'web' or url like 'veribrief://%'),
    constraint articles_demo_no_expiry check (not is_demo or expires_at is null),
    constraint articles_expiry_after_fetch check (expires_at is null or expires_at > fetched_at)
);
create unique index if not exists articles_owner_article_key on articles (coalesce(owner_id, ''), article_id);
create unique index if not exists articles_web_url_key
    on articles (coalesce(owner_id, ''), canonical_url) where origin_type = 'web';
create unique index if not exists articles_text_hash_key
    on articles (coalesce(owner_id, ''), origin_type, content_hash) where origin_type in ('paste', 'upload');
create index if not exists articles_owner_dataset_published_idx
    on articles (owner_id, dataset, published_at desc);
create index if not exists articles_expires_idx
    on articles (expires_at) where not is_pinned and expires_at is not null;

create table if not exists runs (
    run_id text primary key not null,
    owner_id text,
    created_at text not null,
    status text not null check (status in ('running', 'completed', 'failed', 'cancelled')),
    mode text not null check (mode in ('demo', 'live')),
    backend text not null check (backend in ('local', 'llm', 'cross_encoder', 'jev')),
    verification_backend text not null check (verification_backend in ('local', 'llm', 'jev')),
    prompt_version text not null,
    pipeline_version text not null,
    llm_provider_host text,
    llm_model text,
    supported_count integer not null default 0,
    contradicted_count integer not null default 0,
    duration_ms real,
    payload text not null
);
create index if not exists runs_owner_created_idx on runs (owner_id, created_at desc, run_id desc);

create table if not exists feedback (
    id text primary key not null,
    owner_id text,
    run_id text not null references runs (run_id) on delete cascade,
    claim_id text not null,
    label text not null check (label in ('correct', 'incorrect', 'unsure')),
    note text check (length(note) <= 2000),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now'))
);
create index if not exists feedback_run_idx on feedback (run_id);

create table if not exists crawl_cache (
    id text primary key not null,
    owner_id text,
    url text not null check (url like 'http://%' or url like 'https://%'),
    status_code integer not null,
    etag text,
    last_modified text,
    content_hash text,
    fetched_at text not null,
    expires_at text not null
);
create unique index if not exists crawl_cache_owner_url_key on crawl_cache (coalesce(owner_id, ''), url);
create index if not exists crawl_cache_expires_idx on crawl_cache (expires_at);

create table if not exists collections (
    id text primary key not null,
    owner_id text not null,
    name text not null check (length(name) between 1 and 100),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now')),
    constraint collections_owner_name_key unique (owner_id, name)
);
create table if not exists collection_articles (
    collection_id text not null references collections (id) on delete cascade,
    article_uid text not null references articles (uid) on delete cascade,
    added_at text not null default (strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now')),
    primary key (collection_id, article_uid)
);
create index if not exists collection_articles_article_idx on collection_articles (article_uid);
commit;
"""


class SQLiteRepository(_SQLRepository):
    """Owns a local connection and binds writes to one owner."""

    _conflict_owner = "coalesce(owner_id, '')"
    _article_position = "rowid"
    _stores_dataset = True
    _feedback_order = "created_at, rowid"
    _encode_json = staticmethod(json.dumps)
    _decode_json = staticmethod(json.loads)

    def __init__(
        self,
        path: str | PathLike[str],
        *,
        owner_id: UUID | None = None,
        retention: timedelta | None = None,
        clock: Callable[[], datetime] = utcnow,
    ):
        super().__init__(owner_id, retention, clock)
        # LangGraph runs nodes on worker threads while streaming saves on the caller thread.
        self._lock = Lock()
        self._conn = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        try:
            self._conn.execute("pragma foreign_keys = on")
            self._conn.executescript(_SCHEMA)
        except BaseException:
            self._conn.close()
            raise

    def __enter__(self) -> SQLiteRepository:
        return self

    def __exit__(self, *_exc) -> None:
        with self._lock:
            self._conn.close()

    def save_run(self, run: DigestRun) -> None:
        with self._transaction(write=True) as execute:
            self._save_run(execute, public_snapshot(run))

    def table_counts(self) -> dict[str, int]:
        counts = ", ".join(f"(select count(*) from main.{table})" for table in _COUNTED_TABLES)
        with self._transaction() as execute:
            row, = execute(f"select {counts}", ()).fetchall()
        return dict(zip(_COUNTED_TABLES, row, strict=True))

    @contextmanager
    def _transaction(self, *, write: bool = False, reader_allowed: bool = False) -> Iterator[_Execute]:
        with self._lock, self._conn:
            cursor = self._conn.cursor()
            try:
                cursor.execute("begin immediate" if write else "begin")
                yield cursor.execute
            finally:
                cursor.close()

    @staticmethod
    def _time(value: datetime | None) -> str | None:
        if value is None:
            return None
        utc = value.astimezone(UTC) if value.tzinfo is not None else value.replace(tzinfo=UTC)
        return utc.isoformat(timespec="microseconds")
