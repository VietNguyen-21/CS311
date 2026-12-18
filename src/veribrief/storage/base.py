"""Persistence contract shared by the pipeline and storage adapters."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol, runtime_checkable

from veribrief.core.models import (
    Article,
    CrawlEntry,
    DigestRun,
    Feedback,
    Profile,
    ProfileSnapshot,
    Record,
    RunWorkspace,
    Source,
)

CoverageStatus = Literal["empty", "stale", "healthy"]


class SourceCoverage(Record):
    source_id: str
    name: str
    kind: Literal["rss", "github", "arxiv", "web"]
    locator: str
    article_count: int
    live_count: int
    oldest_published_at: datetime | None
    latest_published_at: datetime | None
    expires_at_min: datetime | None
    expires_at_max: datetime | None
    status: CoverageStatus


class SourceLimitReached(ValueError):
    """The write would increase an already full selection of followed sources."""


@dataclass(frozen=True)
class SourceQuota:
    limit: int
    defaults: frozenset[tuple[str, str]]

    def check_activation(self, rows: Sequence[tuple[str, str, str, bool]], key: tuple[str, str]) -> None:
        selection = dict.fromkeys(self.defaults, True)
        selection.update({(kind, locator): active for _, kind, locator, active in rows})
        if not selection.get(key, False) and sum(selection.values()) >= self.limit:
            raise SourceLimitReached()

    def check_delete(self, rows: Sequence[tuple[str, str, str, bool]], source_id: str) -> None:
        key = next(((kind, locator) for id_, kind, locator, _ in rows if id_ == source_id), None)
        if key is not None and key in self.defaults:
            self.check_activation(rows, key)


@runtime_checkable
class Repository(Protocol):
    """Persistence contract. Each instance is bound to one owner."""

    def articles(self, dataset: str | None = None) -> list[Article]: ...
    def corpus_stats(self, now: datetime) -> list[SourceCoverage]: ...
    def table_counts(self) -> dict[str, int]: ...
    def save_run(self, run: DigestRun) -> None: ...

    def upsert_articles(self, articles: Sequence[Article], retention_hours: int | None = None) -> int: ...
    def purge_expired(self, now: datetime) -> int: ...

    def list_profiles(self) -> list[ProfileSnapshot]: ...
    def upsert_profile(self, profile: Profile) -> None: ...
    def delete_profile(self, profile_id: str) -> bool: ...

    def list_sources(self) -> list[Source]: ...
    def upsert_source(self, source: Source, *, quota: SourceQuota | None = None) -> Source: ...
    def delete_source(self, source_id: str, *, quota: SourceQuota | None = None) -> bool: ...

    def get_crawl(self, url: str) -> CrawlEntry | None: ...
    def get_crawls(self, urls: Sequence[str]) -> dict[str, CrawlEntry]: ...
    def put_crawl(self, entry: CrawlEntry) -> None: ...

    def add_feedback(self, run_id: str, claim_id: str, label: str, note: str | None = None) -> str: ...
    def list_feedback(self, run_id: str) -> list[Feedback]: ...

    def get_run(self, run_id: str) -> DigestRun | None: ...
    def list_runs(
        self, limit: int, cursor: tuple[datetime, str] | None = None, *, workspace: RunWorkspace | None = None
    ) -> list[DigestRun]: ...
    def adlc_metrics(
        self, group_by: Literal["prompt_version", "pipeline_version"], start: datetime, end: datetime, *,
        workspace: RunWorkspace | None = None,
    ) -> list[dict]: ...
