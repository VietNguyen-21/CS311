"""Shared-corpus refresh for cron/CLI: fetch enabled shared sources, store, purge."""

from __future__ import annotations

import time
from collections.abc import Callable
from contextlib import closing
from datetime import datetime, timedelta

import httpx

from veribrief.core.models import CrawlEntry, is_source_id
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.ingestion.sources import fetch_source, source_url
from veribrief.storage.base import Repository

_FETCH_CODES = {"fetch_blocked", "robots_disallowed", "fetch_failed", "feed_rejected",
                "content_too_short", "future_dated"}


def _safe_code(code: object) -> str:
    return code if isinstance(code, str) and code in _FETCH_CODES else "fetch_failed"


def _error_code(error: BaseException) -> str:
    return _safe_code(getattr(error, "code", None))


def refresh_corpus(
    repo: Repository, *, fetcher: SafeFetcher, now: datetime, purge_only: bool = False
) -> dict:
    """Refresh enabled shared sources on a system-scope repo, then purge expired rows.

    Per-source failures become one sanitized ``{"source_id", "code"}`` error and
    never abort the batch. ``updated`` is exactly ``fetched - inserted``.
    """
    started = time.monotonic()
    fetched = 0
    inserted = 0
    errors: list[dict] = []

    if not purge_only:
        for source in repo.list_sources():
            if not source.enabled or not source.shared:
                continue
            source_id = source.id if is_source_id(source.id) else "unknown"
            try:
                url = source_url(source)
                crawl = repo.get_crawl(url)
                result = fetch_source(
                    fetcher,
                    source,
                    now=now,
                    etag=crawl.etag if crawl is not None else None,
                    last_modified=crawl.last_modified if crawl is not None else None,
                )
                if not result.not_modified and result.warnings and not result.articles:
                    errors.append(
                        {"source_id": source_id, "code": _safe_code(result.warnings[0].get("code"))}
                    )
                    continue
                if not result.not_modified and result.articles:
                    inserted += repo.upsert_articles(result.articles, retention_hours=source.retention_hours)
                    fetched += len(result.articles)
                repo.put_crawl(
                    CrawlEntry(
                        url=url,
                        status_code=304 if result.not_modified else 200,
                        etag=result.etag,
                        last_modified=result.last_modified,
                        fetched_at=now,
                        expires_at=now + timedelta(hours=source.retention_hours or 24),
                    )
                )
            except Exception as error:  # per-source isolation; never leak details
                errors.append({"source_id": source_id, "code": _error_code(error)})

    purged = repo.purge_expired(now) or 0
    return {
        "fetched": fetched,
        "inserted": inserted,
        "updated": fetched - inserted,
        "purged": purged,
        "errors": errors,
        "errors_count": len(errors),
        "duration_ms": (time.monotonic() - started) * 1000.0,
    }


def refresh_with_fetcher(
    repo: Repository, *,
    now: datetime,
    purge_only: bool = False,
    fetcher_factory: Callable[[], SafeFetcher] = SafeFetcher,
) -> dict:
    """Own the CLI fetcher for the duration of refresh."""
    with closing(fetcher_factory()) as fetcher:
        return refresh_corpus(repo, fetcher=fetcher, now=now, purge_only=purge_only)


def build_fetcher(*, transport: httpx.BaseTransport | None = None) -> SafeFetcher:
    return SafeFetcher(transport=transport)
