"""Shared repository queries, written with SQLite placeholders and schema names."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable, Sequence
from contextlib import AbstractContextManager
from datetime import datetime, timedelta
from typing import Any, Literal, Protocol
from uuid import UUID, uuid4

from veribrief.core.models import (
    Article,
    CrawlEntry,
    DigestRun,
    Feedback,
    Profile,
    ProfileSnapshot,
    RunWorkspace,
    Source,
    is_source_id,
)
from veribrief.core.text import canonical_url
from veribrief.storage._common import (
    _ARTICLE_ID_CONFLICT,
    _SOURCE_ID_CONFLICT,
    _adlc_summary,
    _article_key,
    _article_metadata,
    _content_hash,
    _coverage_status,
    _expires_at,
    _new_feedback,
    _retention_delta,
    _run_key,
    _run_metrics,
)
from veribrief.storage._sql_corpus import (
    ARTICLE_FIELDS,
    SELECT_CORPUS_STATS,
    delete_expired_articles,
    select_articles,
    upsert_article,
)
from veribrief.storage.base import SourceCoverage, SourceQuota

_OWNED = "(owner_id = ? or (owner_id is null and ?))"
_INSERT_SOURCE = """insert into main.sources
    (id, owner_id, kind, locator, retention_hours, name, enabled, created_at)"""


class _Cursor(Protocol):
    @property
    def rowcount(self) -> int: ...

    def fetchone(self) -> tuple | None: ...
    def fetchall(self) -> Sequence[tuple]: ...


_Execute = Callable[[str, tuple], _Cursor]


class _SQLRepository(ABC):
    _conflict_owner = "owner_id"
    _article_position = "article_id"
    _stores_dataset = False
    _feedback_order = "created_at, id"
    _feedback_error: type[Exception] = ValueError
    _profile_requires_owner = False

    def __init__(self, owner_id: UUID | None, retention: timedelta | None, clock: Callable[[], datetime]):
        if retention is not None and retention <= timedelta(0):
            raise ValueError("Retention must be positive")
        self._owner_id = str(owner_id) if owner_id is not None else None
        self._owner_params = (self._owner_id, self._owner_id is None)
        self._retention = retention
        self._clock = clock

    @abstractmethod
    def _transaction(
        self, *, write: bool = False, reader_allowed: bool = False
    ) -> AbstractContextManager[_Execute]: ...

    @staticmethod
    @abstractmethod
    def _time(value: datetime | None) -> datetime | str | None: ...

    @staticmethod
    @abstractmethod
    def _encode_json(value: Any) -> Any: ...

    @staticmethod
    @abstractmethod
    def _decode_json(value: Any) -> Any: ...

    def _encode_array(self, value: list[str]) -> Any:
        return self._encode_json(value)

    def _decode_array(self, value: Any) -> list[str]:
        return self._decode_json(value)

    def articles(self, dataset: str | None = None) -> list[Article]:
        with self._transaction(reader_allowed=True) as execute:
            now = self._time(self._clock())
            params = (self._owner_id, now, now) + ((dataset,) if dataset is not None else ())
            rows = execute(
                select_articles(self._article_position, filter_dataset=dataset is not None), params
            ).fetchall()
            return [self._load_article(row) for row in rows]

    def corpus_stats(self, now: datetime) -> list[SourceCoverage]:
        timestamp = self._time(now)
        with self._transaction(reader_allowed=True) as execute:
            rows = execute(SELECT_CORPUS_STATS, (timestamp, timestamp)).fetchall()
        return [
            SourceCoverage(
                source_id=source_id, name=name, kind=kind, locator=locator, article_count=total, live_count=live,
                oldest_published_at=oldest, latest_published_at=latest, expires_at_min=first_expiry,
                expires_at_max=last_expiry, status=_coverage_status(live, latest, now),
            )
            for source_id, name, kind, locator, total, live, oldest, latest, first_expiry, last_expiry in rows
        ]

    def _load_article(self, row) -> Article:
        # No source_id/language columns in 0001_init.sql: SQL adapters keep those
        # typed fields inside the stored metadata JSON and restore them here.
        metadata = self._decode_json(row[-1])
        fields = dict(zip(ARTICLE_FIELDS, row[:-1], strict=True))
        if isinstance(metadata, dict):
            fields["source_id"] = metadata.pop("source_id", None)
            fields["language"] = metadata.pop("language", None)
            metadata.pop("origin_type", None)
            metadata.pop("pinned", None)
        return Article(**fields, metadata=metadata)

    def upsert_articles(self, articles: Sequence[Article], retention_hours: int | None = None) -> int:
        with self._transaction(write=True) as execute:
            retention = _retention_delta(self._retention, retention_hours)
            return self._write_articles(execute, (self._article_upsert(article, retention) for article in articles))

    def _write_articles(self, execute: _Execute, rows: Iterable[tuple[bool, tuple]]) -> int:
        return sum(
            self._article_inserted(execute(self._article_upsert_sql(web), params).fetchone(), params[0])
            for web, params in rows
        )

    def _article_upsert_sql(self, web: bool, *, guarded: bool = False) -> str:
        return upsert_article(
            self._conflict_owner,
            web=web,
            stores_dataset=self._stores_dataset,
            owner_bound=self._owner_id is not None,
            guarded=guarded,
        )

    @staticmethod
    def _article_inserted(row: tuple | None, uid: str) -> bool:
        if row is None:
            raise ValueError(_ARTICLE_ID_CONFLICT)
        # Updating an existing origin preserves its UID and article ID for collection and citation references.
        return str(row[0]) == uid

    def _article_upsert(self, article: Article, retention: timedelta | None) -> tuple[bool, tuple]:
        owner, origin, pinned = _article_metadata(article, self._owner_id)
        article = article.model_copy(deep=True)
        article.metadata.pop("owner_id", None)
        _, key = _article_key(article, origin)
        web = origin == "web"
        url, content_hash = (key, _content_hash(article.content)) if web else (None, key)
        uid = str(uuid4())
        dataset = "demo" if article.is_demo else "live"
        dataset_params = (dataset,) if self._stores_dataset else ()
        stored_metadata = article.model_dump(mode="json", include={"metadata"})["metadata"]
        for field in ("owner_id", "origin_type", "pinned", "source_id", "language"):
            stored_metadata.pop(field, None)
        if article.source_id is not None:
            stored_metadata["source_id"] = article.source_id
        if article.language is not None:
            stored_metadata["language"] = article.language
        owner_params = (owner,) if owner is not None else ()
        return (
            web,
            (
                uid,
                owner,
                article.id,
                origin,
                article.url,
                url,
                content_hash,
                article.title,
                article.source,
                self._time(article.published_at),
                self._time(article.fetched_at),
                article.content,
                article.content_kind,
                article.is_demo,
                self._encode_json(stored_metadata),
                self._time(_expires_at(article, retention)),
                pinned,
                *dataset_params,
                *owner_params,
                article.id,
                origin,
                key,
            ),
        )

    def purge_expired(self, now: datetime) -> int:
        with self._transaction(write=True) as execute:
            time = self._time(now)
            owned = "and owner_id = ?" if self._owner_id is not None else ""
            params = (time, self._owner_id) if self._owner_id is not None else (time,)
            deleted = execute(
                delete_expired_articles(owner_bound=self._owner_id is not None), params
            ).rowcount
            execute(f"delete from main.crawl_cache where expires_at <= ? {owned}", params)
            return deleted

    def list_profiles(self) -> list[ProfileSnapshot]:
        with self._transaction() as execute:
            rows = execute(
                f"""select id, name, interests, excluded_topics, description, filters
                    from main.profiles where {_OWNED} order by created_at, id""",
                self._owner_params,
            ).fetchall()
            return [
                ProfileSnapshot(
                    id=id_,
                    name=name,
                    interests=self._decode_array(interests),
                    excluded_topics=self._decode_array(excluded),
                    description=description,
                    filters=self._decode_json(filters),
                )
                for id_, name, interests, excluded, description, filters in rows
            ]

    def upsert_profile(self, profile: Profile) -> None:
        self._check_profile_write()
        with self._transaction(write=True) as execute:
            now = self._time(self._clock())
            execute(
                f"""insert into main.profiles (uid, owner_id, id, name, interests, excluded_topics,
                                         description, filters, created_at, updated_at)
                    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    on conflict ({self._conflict_owner}, id) do update set
                        name = excluded.name, interests = excluded.interests, excluded_topics = excluded.excluded_topics,
                        description = excluded.description, filters = excluded.filters, updated_at = excluded.updated_at""",
                (
                    str(uuid4()),
                    self._owner_id,
                    profile.id,
                    profile.name,
                    self._encode_array(profile.interests),
                    self._encode_array(profile.excluded_topics),
                    profile.description,
                    self._encode_json(profile.filters.model_dump(mode="json")),
                    now,
                    now,
                ),
            )

    def delete_profile(self, profile_id: str) -> bool:
        self._check_profile_write()
        with self._transaction(write=True) as execute:
            return (
                execute(
                    f"delete from main.profiles where {_OWNED} and id = ?", (*self._owner_params, profile_id)
                ).rowcount
                > 0
            )

    def _check_profile_write(self) -> None:
        if self._profile_requires_owner and self._owner_id is None:
            raise PermissionError("Postgres profile writes require a user owner")

    def list_sources(self) -> list[Source]:
        with self._transaction(reader_allowed=True) as execute:
            rows = execute(
                """select id, kind, locator, retention_hours, name, enabled, owner_id is null
                   from main.sources where owner_id is null or owner_id = ? order by created_at, id""",
                (self._owner_id,),
            ).fetchall()
            sources = []
            for id_, kind, locator, retention, name, enabled, shared in rows:
                raw_id = str(id_)
                source = Source(
                    id=raw_id if is_source_id(raw_id) else "unknown",
                    kind=kind,
                    locator=locator,
                    retention_hours=retention,
                    name=name,
                    enabled=enabled,
                    shared=shared,
                )
                # Legacy rows retain their actual keys for foreign-key references.
                sources.append(source.model_copy(update={"id": raw_id}))
            return sources

    def _source_write(self, quota: SourceQuota | None) -> AbstractContextManager[_Execute]:
        return self._transaction(write=True)

    def _source_selection(self, execute: _Execute) -> list[tuple[str, str, str, bool]]:
        rows = execute(
            f"select id, kind, locator, enabled from main.sources where {_OWNED}", self._owner_params,
        ).fetchall()
        return [(str(id_), kind, locator, enabled) for id_, kind, locator, enabled in rows]

    def _check_source_upsert(self, execute: _Execute, source: Source, quota: SourceQuota | None) -> None:
        if quota and source.enabled:
            quota.check_activation(self._source_selection(execute), (source.kind, source.locator))

    def upsert_source(self, source: Source, *, quota: SourceQuota | None = None) -> Source:
        with self._source_write(quota) as execute:
            self._check_source_upsert(execute, source, quota)
            source_id = self._save_source_by_locator(execute, source, self._source_params(source))
            return source.model_copy(update={"id": source_id, "shared": self._owner_id is None})

    def _source_params(self, source: Source) -> tuple:
        return (
            source.id,
            self._owner_id,
            source.kind,
            source.locator,
            source.retention_hours,
            source.name,
            source.enabled,
            self._time(self._clock()),
        )

    def _save_source_by_locator(self, execute: _Execute, source: Source, values: tuple) -> str:
        saved = execute(
            f"""{_INSERT_SOURCE}
                select ?, ?, ?, ?, ?, ?, ?, ?
                where not exists (select 1 from main.sources where id = ?
                                  and (not coalesce({_OWNED}, false) or kind <> ? or locator <> ?))
                on conflict ({self._conflict_owner}, kind, locator) do update set
                    retention_hours = excluded.retention_hours, name = excluded.name, enabled = excluded.enabled
                returning id""",
            (*values, source.id, *self._owner_params, source.kind, source.locator),
        ).fetchone()
        if saved is None:
            raise ValueError(_SOURCE_ID_CONFLICT)
        return str(saved[0])

    def delete_source(self, source_id: str, *, quota: SourceQuota | None = None) -> bool:
        with self._source_write(quota) as execute:
            if quota:
                quota.check_delete(self._source_selection(execute), source_id)
            return (
                execute(
                    f"delete from main.sources where {_OWNED} and id = ?", (*self._owner_params, source_id)
                ).rowcount
                > 0
            )

    def get_crawl(self, url: str) -> CrawlEntry | None:
        return next(iter(self.get_crawls([url]).values()), None)

    def get_crawls(self, urls: Sequence[str]) -> dict[str, CrawlEntry]:
        with self._transaction() as execute:
            if not urls:
                return {}
            keys = tuple(dict.fromkeys(map(canonical_url, urls)))
            placeholders = ", ".join("?" for _ in keys)
            rows = execute(
                f"""select url, status_code, etag, last_modified, content_hash, fetched_at, expires_at
                    from main.crawl_cache where {_OWNED} and url in ({placeholders})""",
                (*self._owner_params, *keys),
            ).fetchall()
            fields = (
                "url",
                "status_code",
                "etag",
                "last_modified",
                "content_hash",
                "fetched_at",
                "expires_at",
            )
            return {row[0]: CrawlEntry(**dict(zip(fields, row, strict=True))) for row in rows}

    def put_crawl(self, entry: CrawlEntry) -> None:
        with self._transaction(write=True) as execute:
            execute(
                f"""insert into main.crawl_cache (id, owner_id, url, status_code, etag, last_modified,
                                              content_hash, fetched_at, expires_at)
                    values (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    on conflict ({self._conflict_owner}, url) do update set
                        status_code = excluded.status_code, etag = excluded.etag, last_modified = excluded.last_modified,
                        content_hash = excluded.content_hash, fetched_at = excluded.fetched_at,
                        expires_at = excluded.expires_at""",
                (
                    str(uuid4()),
                    self._owner_id,
                    canonical_url(entry.url),
                    entry.status_code,
                    entry.etag,
                    entry.last_modified,
                    entry.content_hash,
                    self._time(entry.fetched_at),
                    self._time(entry.expires_at),
                ),
            )

    def add_feedback(self, run_id: str, claim_id: str, label: str, note: str | None = None) -> str:
        with self._transaction(write=True) as execute:
            entry = _new_feedback(run_id, claim_id, label, note, self._clock())
            owned = "owner_id is null" if self._owner_id is None else "owner_id = ?"
            owner_params = () if self._owner_id is None else (self._owner_id,)
            inserted = execute(
                f"""insert into main.feedback (id, owner_id, run_id, claim_id, label, note, created_at)
                    select ?, ?, ?, ?, ?, ?, ?
                    where exists (select 1 from main.runs where run_id = ? and {owned})""",
                (
                    entry.id,
                    self._owner_id,
                    entry.run_id,
                    entry.claim_id,
                    entry.label,
                    entry.note,
                    self._time(entry.created_at),
                    run_id,
                    *owner_params,
                ),
            ).rowcount
            if not inserted:
                raise self._feedback_error("Feedback requires an existing run")
            return entry.id

    def list_feedback(self, run_id: str) -> list[Feedback]:
        with self._transaction() as execute:
            rows = execute(
                f"""select id, run_id, claim_id, label, note, created_at from main.feedback
                    where {_OWNED} and run_id = ? order by {self._feedback_order}""",
                (*self._owner_params, run_id),
            ).fetchall()
            return [
                Feedback(id=str(id_), run_id=run, claim_id=claim, label=label, note=note, created_at=created)
                for id_, run, claim, label, note, created in rows
            ]

    def _save_run(self, execute: _Execute, snapshot: DigestRun) -> None:
        created_at, run_id = _run_key(snapshot)
        saved = execute(
            """insert into main.runs (run_id, owner_id, created_at, status, mode, backend, verification_backend,
                                         prompt_version, pipeline_version, llm_provider_host, llm_model,
                                         supported_count, contradicted_count, duration_ms, payload)
                   values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   on conflict (run_id) do update set
                       created_at = excluded.created_at, status = excluded.status, mode = excluded.mode,
                       backend = excluded.backend, verification_backend = excluded.verification_backend,
                       prompt_version = excluded.prompt_version, pipeline_version = excluded.pipeline_version,
                       llm_provider_host = excluded.llm_provider_host, llm_model = excluded.llm_model,
                       supported_count = excluded.supported_count, contradicted_count = excluded.contradicted_count,
                       duration_ms = excluded.duration_ms, payload = excluded.payload
                   where runs.owner_id = excluded.owner_id
                         or (runs.owner_id is null and excluded.owner_id is null)""",
            (
                run_id,
                self._owner_id,
                self._time(created_at),
                snapshot.status,
                snapshot.mode,
                snapshot.backend,
                snapshot.verification_backend,
                snapshot.prompt_version,
                snapshot.pipeline_version,
                snapshot.llm_provider_host,
                snapshot.llm_model,
                *_run_metrics(snapshot),
                self._encode_json(snapshot.model_dump(mode="json")),
            ),
        ).rowcount
        if not saved:
            raise ValueError("Run IDs must be unique")

    def get_run(self, run_id: str) -> DigestRun | None:
        with self._transaction() as execute:
            row = execute(
                f"select payload from main.runs where {_OWNED} and run_id = ?", (*self._owner_params, run_id)
            ).fetchone()
            return DigestRun.model_validate(self._decode_json(row[0])) if row is not None else None

    def list_runs(
        self, limit: int, cursor: tuple[datetime, str] | None = None, *, workspace: RunWorkspace | None = None
    ) -> list[DigestRun]:
        with self._transaction() as execute:
            after = "and (created_at, run_id) < (?, ?)" if cursor is not None else ""
            key = (self._time(cursor[0]), cursor[1]) if cursor is not None else ()
            workspace_filter = "and payload ->> 'workspace' = ?" if workspace is not None else ""
            rows = execute(
                f"""select payload from main.runs where {_OWNED} {after} {workspace_filter}
                    order by created_at desc, run_id desc limit ?""",
                (*self._owner_params, *key, *((workspace,) if workspace is not None else ()), max(0, limit)),
            ).fetchall()
            return [DigestRun.model_validate(self._decode_json(payload)) for (payload,) in rows]

    def adlc_metrics(
        self, group_by: Literal["prompt_version", "pipeline_version"], start: datetime, end: datetime, *,
        workspace: RunWorkspace | None = None,
    ) -> list[dict]:
        with self._transaction() as execute:
            if group_by not in ("prompt_version", "pipeline_version"):
                raise ValueError("Group by prompt_version or pipeline_version")
            workspace_filter = "and payload ->> 'workspace' = ?" if workspace is not None else ""
            rows = execute(
                f"""with window_runs as (
                        select case when ? then prompt_version else pipeline_version end as version,
                               run_id, owner_id, supported_count, contradicted_count, duration_ms
                        from main.runs where {_OWNED} and created_at >= ? and created_at < ? {workspace_filter}
                    ), run_metrics as (
                        select version, count(*) as runs, sum(supported_count) as supported,
                               sum(contradicted_count) as contradicted, avg(duration_ms) as mean_latency
                        from window_runs group by version
                    ), ranked_durations as (
                        select version, duration_ms,
                               cume_dist() over (partition by version order by duration_ms) as cumulative_share
                        from window_runs where duration_ms is not null
                    ), percentiles as (
                        select version, min(duration_ms) as p95_latency
                        from ranked_durations where cumulative_share >= 0.95 group by version
                    ), feedback_metrics as (
                        select r.version,
                               count(case when f.label = 'correct' then 1 end) as correct,
                               count(case when f.label = 'incorrect' then 1 end) as incorrect,
                               count(case when f.label = 'unsure' then 1 end) as unsure
                        from window_runs r join main.feedback f on f.run_id = r.run_id
                            and (f.owner_id = r.owner_id or (f.owner_id is null and r.owner_id is null))
                        group by r.version
                    )
                    select version, runs, supported, contradicted, mean_latency, p95_latency,
                           coalesce(correct, 0), coalesce(incorrect, 0), coalesce(unsure, 0)
                    from run_metrics
                    left join percentiles using (version)
                    left join feedback_metrics using (version)
                    order by version""",
                (group_by == "prompt_version", *self._owner_params, self._time(start), self._time(end),
                 *((workspace,) if workspace is not None else ())),
            ).fetchall()
            return [
                _adlc_summary(
                    version, runs, supported, contradicted, average, p95,
                    {"correct": correct, "incorrect": incorrect, "unsure": unsure},
                )
                for version, runs, supported, contradicted, average, p95, correct, incorrect, unsure in rows
            ]
