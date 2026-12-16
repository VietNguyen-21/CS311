"""Shared-corpus refresh for cron/CLI: fetch enabled shared sources, store, purge."""

from __future__ import annotations

import re
import time
from datetime import timedelta
from typing import Any

from veribrief.core.models import CrawlEntry
from veribrief.ingestion.sources import fetch_source, source_url
from veribrief.storage.base import Repository

_CODE = re.compile(r"[a-z][a-z0-9_]*")


def _safe_code(code: object) -> str:
    return code if isinstance(code, str) and _CODE.fullmatch(code) else "fetch_failed"


def _error_code(error: BaseException) -> str:
    return _safe_code(getattr(error, "code", None))


def refresh_corpus(
    repo: Repository, *, fetcher: Any, now, purge_only: bool = False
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
        active_fetcher = fetcher
        if not hasattr(active_fetcher, "fetch") and callable(active_fetcher):
            try:
                active_fetcher = active_fetcher()
            except Exception:
                active_fetcher = fetcher
        for source in repo.list_sources():
            if not getattr(source, "enabled", True) or not getattr(source, "shared", True):
                continue
            recorded = False
            try:
                url = source_url(source)
                crawl = repo.get_crawl(url)
                result = fetch_source(
                    active_fetcher,
                    source,
                    now=now,
                    etag=crawl.etag if crawl is not None else None,
                    last_modified=crawl.last_modified if crawl is not None else None,
                )
                if result.warnings and not result.articles:
                    errors.append(
                        {"source_id": source.id, "code": _safe_code(result.warnings[0].get("code"))}
                    )
                    recorded = True
                fetched += len(result.articles)
                inserted += (
                    repo.upsert_articles(result.articles, retention_hours=source.retention_hours) or 0
                )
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
                if not recorded:
                    errors.append({"source_id": source.id, "code": _error_code(error)})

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
