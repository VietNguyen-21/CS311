"""Persistence rules shared by the repository adapters."""

import re
from collections.abc import Mapping
from datetime import datetime, timedelta
from hashlib import sha256
from uuid import uuid4

from veribrief.core.models import Article, DigestRun, Feedback, local_article_identity, public_run
from veribrief.core.text import canonical_url, is_safe_article_url, normalize
from veribrief.storage.base import CoverageStatus

Owner = str | None
OriginKey = tuple[str, str]
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.ASCII | re.IGNORECASE)
_SOURCE_ID_CONFLICT = "Source IDs must be unique"
_ARTICLE_ID_CONFLICT = "Article IDs must be unique within the corpus"
_COVERAGE_STALE_AFTER = timedelta(days=14)
_COUNTED_TABLES = ("articles", "sources", "runs", "crawl_cache", "feedback", "profiles")


def _coverage_status(live_count: int, latest: datetime | str | None, now: datetime) -> CoverageStatus:
    if not live_count:
        return "empty"
    if isinstance(latest, str):
        latest = datetime.fromisoformat(latest)
    return "stale" if latest is not None and latest < now - _COVERAGE_STALE_AFTER else "healthy"


def _article_metadata(
    article: Article, owner: Owner, *, trusted_owner: bool = False
) -> tuple[Owner, str, bool]:
    if trusted_owner:
        value = article.metadata.get("owner_id", owner)
        owner = str(value) if value is not None else None
    return owner, article.origin_type, article.is_pinned


def _content_hash(content: str) -> str:
    return sha256(normalize(content).encode("utf-8")).hexdigest()


def _article_key(article: Article, origin: str) -> OriginKey:
    if origin == "web":
        return origin, canonical_url(article.url)
    if origin not in ("paste", "upload"):
        raise ValueError("Article origin_type must be web, paste or upload")
    article.id, article.url = local_article_identity(origin, article.content)
    return origin, _content_hash(article.content)


def _retention_delta(default: timedelta | None, hours: int | None) -> timedelta | None:
    if hours is not None and hours <= 0:
        raise ValueError("Retention hours must be positive")
    return default if hours is None else timedelta(hours=hours)


def _expires_at(article: Article, retention: timedelta | None) -> datetime | None:
    return article.fetched_at + retention if retention is not None and not article.is_demo else None


def _expired(expires_at: datetime | None, pinned: bool, now: datetime) -> bool:
    return expires_at is not None and expires_at <= now and not pinned


# SQL form of _expired, reused for read-time visibility and purge.
_ARTICLE_EXPIRED_SQL = "expires_at is not null and expires_at <= ? and not is_pinned"


def _run_key(run: DigestRun) -> tuple[datetime, str]:
    return run.created_at, run.run_id


def _run_metrics(run: DigestRun) -> tuple[int, int, float | None]:
    return (
        run.metrics.get("supported_claims", 0),
        run.metrics.get("contradicted_claims", 0),
        run.metrics.get("duration_ms"),
    )


def _adlc_summary(
    version: str,
    runs: int,
    supported: int,
    contradicted: int,
    avg_latency_ms: float | None,
    p95_latency_ms: float | None,
    feedback: Mapping[str, int],
) -> dict:
    claims = supported + contradicted
    annotations = sum(feedback.values())
    return {
        "version": version,
        "runs": runs,
        "supported": supported,
        "contradicted": contradicted,
        "supported_ratio": supported / claims if claims else 0.0,
        "contradicted_ratio": contradicted / claims if claims else 0.0,
        "avg_latency_ms": avg_latency_ms,
        "p95_latency_ms": p95_latency_ms,
        "feedback_ratios": {
            label: feedback.get(label, 0) / annotations if annotations else 0.0
            for label in ("correct", "incorrect", "unsure")
        },
    }


def _new_feedback(run_id: str, claim_id: str, label: str, note: str | None, now: datetime) -> Feedback:
    return Feedback(id=str(uuid4()), run_id=run_id, claim_id=claim_id, label=label, note=note, created_at=now)


def _is_bare_hostname(host: str) -> bool:
    try:
        name = host.encode("idna").decode("ascii").removesuffix(".")
    except UnicodeError:
        return False
    return len(name) <= 253 and all(_HOST_LABEL.fullmatch(label) for label in name.split("."))


def _check_snapshot_urls(run: DigestRun) -> None:
    error = "Run snapshots require a bare provider hostname and URLs without userinfo"
    host = run.llm_provider_host
    if host is not None and not _is_bare_hostname(host):
        raise ValueError(error)
    for item in run.items:
        urls = (
            item.url,
            *(evidence.url for claim in item.claims for evidence in claim.evidence),
            *(evidence.url for claim in item.contradicted_claims for evidence in claim.evidence),
            *(source.get("url") for source in item.background),
        )
        if not all(is_safe_article_url(url) for url in urls):
            raise ValueError(error)


# Phase 3 services calls public_run() before saving; adapters then keep only
# the URL check below (F-11).
def public_snapshot(run: DigestRun) -> DigestRun:
    snapshot = public_run(run)
    _check_snapshot_urls(snapshot)
    return snapshot
