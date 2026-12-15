"""Persistence rules shared by the repository adapters."""

import re
from collections.abc import Iterator
from datetime import datetime, timedelta
from hashlib import sha256
from urllib.parse import urlsplit
from uuid import uuid4

from veribrief.core.models import Article, DigestRun, Feedback, stable_id
from veribrief.core.text import canonical_url, normalize

Owner = str | None
OriginKey = tuple[str, str]
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.ASCII | re.IGNORECASE)
_SOURCE_ID_CONFLICT = "Source IDs must be unique"


def _article_metadata(
    article: Article, owner: Owner, *, trusted_owner: bool = False
) -> tuple[Owner, str, bool]:
    metadata = article.metadata
    if trusted_owner:
        value = metadata.get("owner_id", owner)
        owner = str(value) if value is not None else None
    return owner, metadata.get("origin_type", "web"), metadata.get("pinned") is True


def _content_hash(content: str) -> str:
    return sha256(normalize(content).encode("utf-8")).hexdigest()


def _article_key(article: Article, origin: str) -> OriginKey:
    if origin == "web":
        return origin, canonical_url(article.url)
    if origin not in ("paste", "upload"):
        raise ValueError("Article origin_type must be web, paste or upload")
    article.id = stable_id(origin + "\n" + normalize(article.content), "a_")
    article.url = f"veribrief://{origin}/{article.id}"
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


def _new_feedback(run_id: str, claim_id: str, label: str, note: str | None, now: datetime) -> Feedback:
    return Feedback(id=str(uuid4()), run_id=run_id, claim_id=claim_id, label=label, note=note, created_at=now)


def _is_bare_hostname(host: str) -> bool:
    try:
        name = host.encode("idna").decode("ascii").removesuffix(".")
    except UnicodeError:
        return False
    return len(name) <= 253 and all(_HOST_LABEL.fullmatch(label) for label in name.split("."))


def _unsafe_snapshot_url(url: str) -> bool:
    try:
        parts = urlsplit(url)
    except ValueError:
        return True
    return parts.username is not None or (parts.scheme in ("http", "https") and not parts.netloc)


def _background_urls(value: object) -> Iterator[str]:
    if isinstance(value, dict):
        for key, entry in value.items():
            if isinstance(entry, str) and isinstance(key, str) and (key == "url" or key.endswith("_url")):
                yield entry
            else:
                yield from _background_urls(entry)
    elif isinstance(value, (list, tuple)):
        for entry in value:
            yield from _background_urls(entry)


def _snapshot_urls(run: DigestRun) -> Iterator[str]:
    for item in run.items:
        yield item.url
        for claim in item.claims:
            yield from (evidence.url for evidence in claim.evidence)
        yield from _background_urls(item.background)


def _check_snapshot_urls(run: DigestRun) -> None:
    host = run.llm_provider_host
    if (host is not None and not _is_bare_hostname(host)) or any(
        _unsafe_snapshot_url(url) for url in _snapshot_urls(run)
    ):
        raise ValueError("Run snapshots require a bare provider hostname and URLs without userinfo")


# shortcut: Phase 3 moves this to services.public_run(); then adapters store the already-public run and this
# function, plus its three call sites, are deleted (F-11).
def public_snapshot(run: DigestRun) -> DigestRun:
    snapshot = run.model_copy(deep=True, update={"decisions": []})
    for item in snapshot.items:
        if snapshot.status != "completed" or not snapshot.options.verify:
            item.summary = ""
        if snapshot.status != "completed":
            item.claims = []
        item.initial_claims = []
    _check_snapshot_urls(snapshot)
    return snapshot
