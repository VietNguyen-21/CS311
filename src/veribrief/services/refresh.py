"""Shared-corpus refresh for cron/CLI: fetch enabled shared sources, store, purge."""

from __future__ import annotations

import time
from asyncio import CancelledError
from collections.abc import Callable
from contextlib import AbstractContextManager, closing, nullcontext
from datetime import datetime, timedelta

import httpx
import psycopg
from pydantic import ValidationError

from veribrief.core.models import CrawlEntry, Source, is_source_id
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.ingestion.sources import fetch_source, source_url
from veribrief.storage.base import Repository

_FETCH_CODES = {"fetch_blocked", "robots_disallowed", "fetch_failed", "feed_rejected",
                "content_too_short", "future_dated"}
_TTL_RESERVE_S = 2.0


def _safe_code(code: object) -> str:
    return code if isinstance(code, str) and code in _FETCH_CODES else "fetch_failed"


def _error_code(error: BaseException) -> str:
    return _safe_code(getattr(error, "code", None))


def _storage_budget(
    limit_storage: Callable[[float], AbstractContextManager[None]] | None, deadline: float | None,
) -> AbstractContextManager[None]:
    if deadline is None:
        return nullcontext()
    if time.monotonic() >= deadline:
        raise TimeoutError
    return nullcontext() if limit_storage is None else limit_storage(deadline)


def _source_id(source: Source) -> str:
    return source.id if is_source_id(source.id) else "unknown"


def _refresh_sources(
    repo: Repository, errors: list[dict], limit_storage: Callable[[float], AbstractContextManager[None]] | None,
    deadline: float | None,
) -> tuple[list[tuple[Source, str]], dict[str, CrawlEntry]]:
    with _storage_budget(limit_storage, deadline):
        configured = repo.list_sources()
    sources = []
    for source in configured:
        if source.enabled and source.shared:
            try:
                sources.append((source, source_url(source)))
            except ValueError as error:
                errors.append({"source_id": _source_id(source), "code": _error_code(error)})
    try:
        with _storage_budget(limit_storage, deadline):
            crawls = repo.get_crawls([url for _, url in sources]) if sources else {}
    except ValidationError:
        valid_sources = []
        crawls = {}
        for source, url in sources:
            try:
                with _storage_budget(limit_storage, deadline):
                    entry = repo.get_crawl(url)
            except ValidationError as error:
                errors.append({"source_id": _source_id(source), "code": _error_code(error)})
                continue
            valid_sources.append((source, url))
            if entry is not None:
                crawls[url] = entry
        sources = valid_sources
    fetched_at = {url: entry.fetched_at for url, entry in crawls.items()}
    sources.sort(key=lambda item: (item[1] in fetched_at, fetched_at.get(item[1])))
    return sources, crawls


def refresh_corpus(
    repo: Repository, *, fetcher: SafeFetcher, now: datetime, purge_only: bool = False,
    deadline: float | None = None,
    limit_storage: Callable[[float], AbstractContextManager[None]] | None = None,
) -> dict:
    """Refresh enabled shared sources on a system-scope repo, then purge expired rows.

    Per-source ingestion failures become sanitized ``{"source_id", "code"}`` errors.
    Postgres failures abort the batch for the caller to report.
    """
    started = time.monotonic()
    fetched = 0
    inserted = 0
    errors: list[dict] = []
    partial = False
    work_deadline = deadline - _TTL_RESERVE_S if deadline is not None else None

    if not purge_only:
        try:
            sources, crawls = _refresh_sources(repo, errors, limit_storage, work_deadline)
        except TimeoutError:
            if deadline is None:
                raise
            sources = []
            partial = True

        for source, url in sources:
            source_id = _source_id(source)
            try:
                crawl = crawls.get(url)
                if crawl is not None and crawl.expires_at <= now:
                    crawl = None
                if work_deadline is not None and time.monotonic() >= work_deadline:
                    raise TimeoutError
                result = fetch_source(
                    fetcher,
                    source,
                    now=now,
                    etag=crawl.etag if crawl is not None else None,
                    last_modified=crawl.last_modified if crawl is not None else None,
                    deadline=work_deadline,
                    respect_robots=True,
                )
                with _storage_budget(limit_storage, work_deadline):
                    if not result.not_modified and result.warnings and not result.articles:
                        errors.append(
                            {"source_id": source_id, "code": _safe_code(result.warnings[0].get("code"))}
                        )
                        continue
                    if not result.not_modified and result.articles:
                        inserted += repo.upsert_articles(result.articles, retention_hours=source.retention_hours)
                        fetched += len(result.articles)
                with _storage_budget(limit_storage, work_deadline):
                    entry = CrawlEntry(
                        url=url,
                        status_code=304 if result.not_modified else 200,
                        etag=result.etag,
                        last_modified=result.last_modified,
                        fetched_at=now,
                        # A conditional response does not extend the lifetime of the stored articles.
                        expires_at=(crawl.expires_at if result.not_modified and crawl is not None
                                    else now + timedelta(hours=source.retention_hours or 24)),
                    )
                    repo.put_crawl(entry)
                    crawls[url] = entry
            except (CancelledError, TimeoutError):
                if deadline is None:
                    raise
                partial = True
                break
            except psycopg.Error:
                raise
            except Exception as error:  # per-source isolation; never leak details
                errors.append({"source_id": source_id, "code": _error_code(error)})

    purged = 0
    try:
        with _storage_budget(limit_storage, deadline):
            purged = repo.purge_expired(now) or 0
    except TimeoutError:
        if deadline is None:
            raise
        partial = True
    summary = {
        "fetched": fetched,
        "inserted": inserted,
        "updated": fetched - inserted,
        "purged": purged,
        "errors": errors,
        "errors_count": len(errors),
        "duration_ms": (time.monotonic() - started) * 1000.0,
    }
    if partial:
        summary["partial"] = True
    return summary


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
