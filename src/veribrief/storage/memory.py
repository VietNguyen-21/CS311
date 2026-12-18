"""In-memory reference implementation of the storage contract."""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from math import ceil
from statistics import mean
from threading import Lock
from typing import Literal
from uuid import UUID

from veribrief.core.models import (
    Article,
    CrawlEntry,
    DigestRun,
    Feedback,
    Profile,
    ProfileSnapshot,
    RunWorkspace,
    Source,
    utcnow,
)
from veribrief.core.text import canonical_url
from veribrief.storage._common import (
    _ARTICLE_ID_CONFLICT,
    _SOURCE_ID_CONFLICT,
    OriginKey,
    Owner,
    _adlc_summary,
    _article_key,
    _article_metadata,
    _coverage_status,
    _expired,
    _expires_at,
    _new_feedback,
    _retention_delta,
    _run_key,
    _run_metrics,
    public_snapshot,
)
from veribrief.storage.base import SourceCoverage, SourceQuota


@dataclass(frozen=True)
class _ArticleRow:
    article: Article
    expires_at: datetime | None
    pinned: bool

    def expired(self, now: datetime) -> bool:
        return _expired(self.expires_at, self.pinned, now)


@dataclass(frozen=True)
class _RunRow:
    run: DigestRun
    supported: int
    contradicted: int
    duration_ms: float | None


class MemoryRepository:
    """Owner-bound, isolated storage. Trusted seeds can carry metadata['owner_id']."""

    def __init__(
        self,
        articles: Sequence[Article] = (),
        *,
        owner_id: UUID | None = None,
        retention: timedelta | None = None,
        clock: Callable[[], datetime] = utcnow,
    ):
        if retention is not None and retention <= timedelta(0):
            raise ValueError("Retention must be positive")
        self._owner_id = str(owner_id) if owner_id is not None else None
        self._retention = retention
        self._clock = clock
        self._lock = Lock()
        self._articles: dict[Owner, dict[OriginKey, _ArticleRow]] = {}
        self._profiles: dict[str, ProfileSnapshot] = {}
        self._sources: dict[tuple[Owner, str, str], Source] = {}
        self._crawl: dict[tuple[Owner, str], CrawlEntry] = {}
        self._runs: dict[str, _RunRow] = {}
        self._feedback: dict[str, list[Feedback]] = {}

        seeds: dict[Owner, list[Article]] = defaultdict(list)
        for article in articles:
            owner, _, _ = _article_metadata(article, self._owner_id, trusted_owner=True)
            seeds[owner].append(article)
        for owner, batch in seeds.items():
            self._upsert_articles(owner, batch, retention)

    def articles(self, dataset: str | None = None) -> list[Article]:
        now = self._clock()
        visible: dict[str, Article] = {}
        with self._lock:
            owners = (None,) if self._owner_id is None else (None, self._owner_id)
            for owner in owners:
                for row in self._articles.get(owner, {}).values():
                    article = row.article
                    if row.expired(now) or article.published_at > now:
                        continue
                    if dataset is None or dataset == ("demo" if article.is_demo else "live"):
                        visible[article.id] = article
        return [article.model_copy(deep=True) for article in visible.values()]

    def corpus_stats(self, now: datetime) -> list[SourceCoverage]:
        with self._lock:
            sources = sorted(
                (source for (owner, _, _), source in self._sources.items() if owner is None),
                key=lambda source: source.id,
            )
            by_source: dict[str | None, list[_ArticleRow]] = defaultdict(list)
            for row in self._articles.get(None, {}).values():
                by_source[row.article.source_id].append(row)
            coverage = []
            for source in sources:
                rows = by_source[source.id]
                dates = [row.article.published_at for row in rows]
                expiries = [row.expires_at for row in rows if row.expires_at is not None]
                live = sum(
                    not row.article.is_demo and row.article.published_at <= now
                    and (row.expires_at is None or row.expires_at > now)
                    for row in rows
                )
                latest = max(dates, default=None)
                coverage.append(SourceCoverage(
                    source_id=source.id, name=source.name, kind=source.kind, locator=source.locator,
                    article_count=len(rows), live_count=live,
                    oldest_published_at=min(dates, default=None), latest_published_at=latest,
                    expires_at_min=min(expiries, default=None), expires_at_max=max(expiries, default=None),
                    status=_coverage_status(live, latest, now),
                ))
            return coverage

    def table_counts(self) -> dict[str, int]:
        with self._lock:
            return {
                "articles": sum(len(rows) for rows in self._articles.values()),
                "sources": len(self._sources),
                "runs": len(self._runs),
                "crawl_cache": len(self._crawl),
                "feedback": sum(len(rows) for rows in self._feedback.values()),
                "profiles": len(self._profiles),
            }

    def upsert_articles(self, articles: Sequence[Article], retention_hours: int | None = None) -> int:
        retention = _retention_delta(self._retention, retention_hours)
        with self._lock:
            return self._upsert_articles(self._owner_id, articles, retention)

    def _upsert_articles(self, owner: Owner, articles: Sequence[Article], retention: timedelta | None) -> int:
        rows = self._articles.get(owner, {}).copy()
        ids = {row.article.id: key for key, row in rows.items()}
        previous_count = len(rows)
        for article in articles:
            _, origin, pinned = _article_metadata(article, owner)
            article = article.model_copy(deep=True)
            article.metadata.pop("owner_id", None)
            key = _article_key(article, origin)
            if article.id in ids and ids[article.id] != key:
                raise ValueError(_ARTICLE_ID_CONFLICT)
            previous = rows.get(key)
            if previous is not None:
                # An update to the same origin key preserves the original identity used by citations.
                article.id = previous.article.id
            expires_at = _expires_at(article, retention)
            pinned = pinned or (previous is not None and previous.pinned)
            article.is_pinned = pinned
            rows[key] = _ArticleRow(article, expires_at, pinned)
            ids[article.id] = key
        self._articles[owner] = rows
        return len(rows) - previous_count

    def purge_expired(self, now: datetime) -> int:
        with self._lock:
            expired_articles = [
                (owner, key)
                for owner, rows in self._articles.items()
                if self._owner_id is None or owner == self._owner_id
                for key, row in rows.items()
                if row.expired(now)
            ]
            expired_crawl = [
                key
                for key, entry in self._crawl.items()
                if (self._owner_id is None or key[0] == self._owner_id) and entry.expires_at <= now
            ]
            for owner, key in expired_articles:
                del self._articles[owner][key]
            for key in expired_crawl:
                del self._crawl[key]
            return len(expired_articles)

    def list_profiles(self) -> list[ProfileSnapshot]:
        with self._lock:
            return [profile.model_copy(deep=True) for profile in self._profiles.values()]

    def upsert_profile(self, profile: Profile) -> None:
        with self._lock:
            self._profiles[profile.id] = ProfileSnapshot.model_validate(profile.model_dump())

    def delete_profile(self, profile_id: str) -> bool:
        with self._lock:
            return self._profiles.pop(profile_id, None) is not None

    def list_sources(self) -> list[Source]:
        with self._lock:
            return [
                source.model_copy(deep=True)
                for (owner, _, _), source in self._sources.items()
                if owner is None or owner == self._owner_id
            ]

    def _source_selection(self) -> list[tuple[str, str, str, bool]]:
        return [
            (row.id, kind, locator, row.enabled)
            for (owner, kind, locator), row in self._sources.items()
            if owner == self._owner_id
        ]

    def upsert_source(self, source: Source, *, quota: SourceQuota | None = None) -> Source:
        key = self._owner_id, source.kind, source.locator
        with self._lock:
            if any(other != key and row.id == source.id for other, row in self._sources.items()):
                raise ValueError(_SOURCE_ID_CONFLICT)
            if quota and source.enabled:
                quota.check_activation(self._source_selection(), (source.kind, source.locator))
            previous = self._sources.get(key)
            source_id = previous.id if previous is not None else source.id
            saved = source.model_copy(update={"id": source_id, "shared": self._owner_id is None})
            self._sources[key] = saved
            return saved.model_copy()

    def delete_source(self, source_id: str, *, quota: SourceQuota | None = None) -> bool:
        with self._lock:
            if quota:
                quota.check_delete(self._source_selection(), source_id)
            key = next(
                (
                    key
                    for key, source in self._sources.items()
                    if key[0] == self._owner_id and source.id == source_id
                ),
                None,
            )
            return key is not None and self._sources.pop(key, None) is not None

    def get_crawl(self, url: str) -> CrawlEntry | None:
        return next(iter(self.get_crawls([url]).values()), None)

    def get_crawls(self, urls: Sequence[str]) -> dict[str, CrawlEntry]:
        with self._lock:
            keys = dict.fromkeys(map(canonical_url, urls))
            return {
                url: self._crawl[self._owner_id, url].model_copy()
                for url in keys if (self._owner_id, url) in self._crawl
            }

    def put_crawl(self, entry: CrawlEntry) -> None:
        url = canonical_url(entry.url)
        with self._lock:
            self._crawl[self._owner_id, url] = entry.model_copy(update={"url": url})

    def add_feedback(self, run_id: str, claim_id: str, label: str, note: str | None = None) -> str:
        entry = _new_feedback(run_id, claim_id, label, note, self._clock())
        with self._lock:
            if run_id not in self._runs:
                raise ValueError("Feedback requires an existing run")
            self._feedback.setdefault(run_id, []).append(entry)
        return entry.id

    def list_feedback(self, run_id: str) -> list[Feedback]:
        with self._lock:
            entries = sorted(self._feedback.get(run_id, ()), key=lambda entry: entry.created_at)
            return [entry.model_copy() for entry in entries]

    def save_run(self, run: DigestRun) -> None:
        snapshot = public_snapshot(run)
        with self._lock:
            self._runs[run.run_id] = _RunRow(snapshot, *_run_metrics(snapshot))

    def get_run(self, run_id: str) -> DigestRun | None:
        with self._lock:
            row = self._runs.get(run_id)
            return row.run.model_copy(deep=True) if row is not None else None

    def list_runs(
        self, limit: int, cursor: tuple[datetime, str] | None = None, *, workspace: RunWorkspace | None = None
    ) -> list[DigestRun]:
        with self._lock:
            runs = sorted((row.run for row in self._runs.values()), key=_run_key, reverse=True)
        page = [
            run for run in runs
            if (workspace is None or run.workspace == workspace) and (cursor is None or _run_key(run) < cursor)
        ][: max(0, limit)]
        return [run.model_copy(deep=True) for run in page]

    def adlc_metrics(
        self, group_by: Literal["prompt_version", "pipeline_version"], start: datetime, end: datetime, *,
        workspace: RunWorkspace | None = None,
    ) -> list[dict]:
        if group_by not in ("prompt_version", "pipeline_version"):
            raise ValueError("Group by prompt_version or pipeline_version")
        start = start.replace(tzinfo=start.tzinfo or UTC)
        end = end.replace(tzinfo=end.tzinfo or UTC)
        groups: dict[str, list[_RunRow]] = defaultdict(list)
        feedback: dict[str, Counter[str]] = defaultdict(Counter)
        with self._lock:
            for row in self._runs.values():
                if workspace is not None and row.run.workspace != workspace:
                    continue
                created_at = row.run.created_at
                if start <= created_at.replace(tzinfo=created_at.tzinfo or UTC) < end:
                    version = getattr(row.run, group_by)
                    groups[version].append(row)
                    feedback[version].update(entry.label for entry in self._feedback.get(row.run.run_id, ()))

        results = []
        for version, rows in sorted(groups.items()):
            durations = sorted(row.duration_ms for row in rows if row.duration_ms is not None)
            results.append(
                _adlc_summary(
                    version, len(rows), sum(row.supported for row in rows), sum(row.contradicted for row in rows),
                    mean(durations) if durations else None,
                    durations[ceil(0.95 * len(durations)) - 1] if durations else None,
                    feedback[version],
                )
            )
        return results
