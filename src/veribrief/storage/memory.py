"""In-memory reference implementation of the storage contract."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from hashlib import sha256
from statistics import mean
from threading import Lock
from typing import Literal
from uuid import UUID, uuid4

from veribrief.core.models import Article, CrawlEntry, DigestRun, Feedback, Profile, Source, stable_id, utcnow
from veribrief.core.text import canonical_url, normalize

Owner = str | None
OriginKey = tuple[str, str]


@dataclass(frozen=True)
class _ArticleRow:
    article: Article
    expires_at: datetime | None
    pinned: bool

    def expired(self, now: datetime) -> bool:
        return self.expires_at is not None and self.expires_at <= now and not self.pinned


@dataclass(frozen=True)
class _RunRow:
    run: DigestRun
    supported: int
    contradicted: int
    duration_ms: float | None


def _article_key(article: Article) -> OriginKey:
    origin = article.metadata.get("origin_type", "web")
    if origin == "web":
        return "web", canonical_url(article.url)
    if origin not in ("paste", "upload"):
        raise ValueError("Article origin_type must be web, paste or upload")
    content = normalize(article.content)
    article.id = stable_id(origin + "\n" + content, "a_")
    article.url = f"veribrief://{origin}/{article.id}"
    return origin, sha256(content.encode("utf-8")).hexdigest()


def _run_key(run: DigestRun) -> tuple[datetime, str]:
    return run.created_at, run.run_id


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
        self._profiles: dict[str, Profile] = {}
        self._sources: dict[tuple[Owner, str, str], Source] = {}
        self._crawl: dict[tuple[Owner, str], CrawlEntry] = {}
        self._runs: dict[str, _RunRow] = {}
        self._feedback: dict[str, list[Feedback]] = {}

        seeds: dict[Owner, list[Article]] = defaultdict(list)
        for article in articles:
            owner = article.metadata.get("owner_id", self._owner_id)
            seeds[str(owner) if owner is not None else None].append(article)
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

    def upsert_articles(self, articles: Sequence[Article], retention_hours: int | None = None) -> int:
        if retention_hours is not None and retention_hours <= 0:
            raise ValueError("Retention hours must be positive")
        retention = self._retention if retention_hours is None else timedelta(hours=retention_hours)
        with self._lock:
            return self._upsert_articles(self._owner_id, articles, retention)

    def _upsert_articles(self, owner: Owner, articles: Sequence[Article], retention: timedelta | None) -> int:
        rows = self._articles.get(owner, {}).copy()
        ids = {row.article.id: key for key, row in rows.items()}
        previous_count = len(rows)
        for article in articles:
            article = article.model_copy(deep=True)
            article.metadata.pop("owner_id", None)
            key = _article_key(article)
            if article.id in ids and ids[article.id] != key:
                raise ValueError("Article IDs must be unique within the corpus")
            previous = rows.get(key)
            if previous is not None:
                # An update to the same origin key preserves the original identity used by citations.
                article.id = previous.article.id
            expires_at = (
                article.fetched_at + retention if retention is not None and not article.is_demo else None
            )
            pinned = article.metadata.get("pinned") is True or (previous is not None and previous.pinned)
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

    def list_profiles(self) -> list[Profile]:
        with self._lock:
            return [profile.model_copy(deep=True) for profile in self._profiles.values()]

    def upsert_profile(self, profile: Profile) -> None:
        with self._lock:
            self._profiles[profile.id] = profile.model_copy(deep=True)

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

    def upsert_source(self, source: Source) -> None:
        key = self._owner_id, source.kind, source.locator
        with self._lock:
            if any(other != key and row.id == source.id for other, row in self._sources.items()):
                raise ValueError("Source IDs must be unique")
            previous = self._sources.get(key)
            source_id = previous.id if previous is not None else source.id
            self._sources[key] = source.model_copy(update={"id": source_id, "shared": self._owner_id is None})

    def delete_source(self, source_id: str) -> bool:
        with self._lock:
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
        with self._lock:
            entry = self._crawl.get((self._owner_id, canonical_url(url)))
            return entry.model_copy() if entry is not None else None

    def put_crawl(self, entry: CrawlEntry) -> None:
        url = canonical_url(entry.url)
        with self._lock:
            self._crawl[self._owner_id, url] = entry.model_copy(update={"url": url})

    def add_feedback(self, run_id: str, claim_id: str, label: str, note: str | None = None) -> str:
        entry = Feedback.model_validate(
            {
                "id": str(uuid4()),
                "run_id": run_id,
                "claim_id": claim_id,
                "label": label,
                "note": note,
                "created_at": self._clock(),
            }
        )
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
        supported = contradicted = 0
        snapshot = run.model_copy(deep=True, update={"decisions": []})
        for item in snapshot.items:
            if snapshot.status == "completed" and snapshot.options.verify:
                supported += sum(claim.verdict == "supported" for claim in item.claims)
                # Phase 1 records verifier contradictions in the initial claims before editing.
                contradicted += sum(claim.verdict == "contradicted" for claim in item.initial_claims)
            else:
                item.summary = ""
            if snapshot.status != "completed":
                item.claims = []
            item.initial_claims = []
        with self._lock:
            self._runs[run.run_id] = _RunRow(
                snapshot, supported, contradicted, run.metrics.get("duration_ms")
            )

    def get_run(self, run_id: str) -> DigestRun | None:
        with self._lock:
            row = self._runs.get(run_id)
            return row.run.model_copy(deep=True) if row is not None else None

    def list_runs(self, limit: int, cursor: tuple[datetime, str] | None = None) -> list[DigestRun]:
        with self._lock:
            runs = sorted((row.run for row in self._runs.values()), key=_run_key, reverse=True)
        page = [run for run in runs if cursor is None or _run_key(run) < cursor][: max(0, limit)]
        return [run.model_copy(deep=True) for run in page]

    def adlc_metrics(
        self, group_by: Literal["prompt_version", "pipeline_version"], start: datetime, end: datetime
    ) -> list[dict]:
        groups: dict[str, list[_RunRow]] = defaultdict(list)
        with self._lock:
            for row in self._runs.values():
                if start <= row.run.created_at < end:
                    groups[getattr(row.run, group_by)].append(row)

        results = []
        for version, rows in sorted(groups.items()):
            supported = sum(row.supported for row in rows)
            contradicted = sum(row.contradicted for row in rows)
            durations = [row.duration_ms for row in rows if row.duration_ms is not None]
            results.append(
                {
                    "version": version,
                    "runs": len(rows),
                    "supported": supported,
                    "contradicted": contradicted,
                    "supported_ratio": supported / (supported + contradicted)
                    if supported + contradicted
                    else 0.0,
                    "avg_latency_ms": mean(durations) if durations else None,
                }
            )
        return results
