"""Request-scoped service and storage setup for the deployed API."""

import os
import time
from collections.abc import Callable, Iterator
from contextlib import ExitStack, closing, contextmanager, nullcontext
from datetime import datetime
from importlib.metadata import version
from typing import Literal

import httpx
import psycopg

from veribrief.core import config
from veribrief.core.models import utcnow
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.storage.base import Repository
from veribrief.storage.memory import MemoryRepository
from veribrief.storage.postgres import SupabasePostgresRepository
from veribrief.storage.sqlite import SQLiteRepository

from .auth import AuthenticatedUser, auth_issuer
from .errors import WorkbenchError
from .refresh import refresh_corpus
from .workbench import Workbench

# Leave time for TTL cleanup and the response within Vercel's 60-second function limit.
_CRON_BUDGET_S = 45.0


def dev_mode() -> bool:
    return os.environ.get("VERIBRIEF_DEV_MODE", "").strip().lower() == "true"


def _dev_repository(clock: Callable[[], datetime] = utcnow) -> SQLiteRepository:
    return SQLiteRepository(config.data_directory() / "veribrief.sqlite", clock=clock)


@contextmanager
def _postgres_session(
    url: str, *, scope: Literal["reader", "cron", "user"], clock: Callable[[], datetime],
    user: AuthenticatedUser | None = None,
) -> Iterator[SupabasePostgresRepository]:
    identity = {"owner_id": user.owner_id, "jwt_claims": user.claims} if user is not None else {}
    with ExitStack() as stack:
        try:
            repository = stack.enter_context(
                SupabasePostgresRepository.connect(url, scope=scope, clock=clock, **identity)
            )
        except (ValueError, psycopg.Error):
            raise WorkbenchError("storage_unavailable") from None
        yield repository


@contextmanager
def brief_session(
    *,
    user: AuthenticatedUser | None = None,
    fetcher_factory: Callable[[], SafeFetcher] = SafeFetcher,
    provider_transport: httpx.BaseTransport | None = None,
    clock: Callable[[], datetime] = utcnow,
) -> Iterator[Workbench]:
    dev = dev_mode()
    url = os.environ.get("DATABASE_URL")
    scope: Literal["user", "reader"] | None = None
    if url:
        scope = "user" if user is not None else "reader"
        storage = _postgres_session(url, scope=scope, clock=clock, user=user)
    elif user is not None:
        raise WorkbenchError("storage_unavailable")
    else:
        storage = _dev_repository(clock) if dev else nullcontext(MemoryRepository(clock=clock))
    with storage as repository:
        yield Workbench(
            repository,
            repository_scope=scope,
            anonymous_dev_store=annotation_store if scope == "reader" and dev else None,
            dev_mode=dev,
            deployed=True,
            fetcher_factory=fetcher_factory,
            provider_transport=provider_transport,
            clock=clock,
            run_timeout_s=float(os.environ.get("VERIBRIEF_RUN_TIMEOUT_S", "55")),
        )


@contextmanager
def account_session(user: AuthenticatedUser) -> Iterator[SupabasePostgresRepository]:
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise WorkbenchError("storage_unavailable")
    try:
        with _postgres_session(url, scope="user", user=user, clock=utcnow) as repository:
            yield repository
    except psycopg.Error:
        raise WorkbenchError("storage_unavailable") from None


def refresh_shared_corpus() -> dict:
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise WorkbenchError("storage_unavailable")
    started = time.monotonic()
    try:
        with _postgres_session(url, scope="cron", clock=utcnow) as repository, closing(SafeFetcher()) as fetcher:
            result = refresh_corpus(
                repository, fetcher=fetcher, now=utcnow(),
                deadline=started + _CRON_BUDGET_S, limit_storage=repository.time_budget,
            )
    except psycopg.Error:
        raise WorkbenchError("storage_unavailable") from None
    return result | {"duration_ms": (time.monotonic() - started) * 1000.0}


@contextmanager
def annotation_store(user: AuthenticatedUser | None = None) -> Iterator[Repository]:
    storage = account_session(user) if user is not None else _dev_repository()
    with storage as repository:
        yield repository


def health() -> dict:
    dev = dev_mode()
    url = os.environ.get("DATABASE_URL")
    backend, status = "memory", "not_configured"
    if url or dev:
        backend = "supabase" if url else "sqlite"
        try:
            with SupabasePostgresRepository.connect(url, scope="reader") if url else _dev_repository():
                status = "ok"
        except Exception:
            status = "unavailable"
    result = {
        "status": "degraded" if status == "unavailable" else "ok",
        "version": version("veribrief"),
        "dev_mode": dev,
        "modes": {"local": True, "byok": True, "llm_crawl": "byok_only"},
        "storage": {"backend": backend, "status": status},
        "db_configured": bool(url),
        "llm": _llm_health(dev),
    }
    if not dev:
        result["auth"] = {"enabled": auth_issuer() is not None}
    return result


def _llm_health(dev: bool) -> dict:
    default, providers = config.server_llm_providers()
    credentials = providers.get(default)
    if not dev:
        return {"server_ai": default == "local" or credentials is not None}
    model = credentials.llm_model if credentials is not None else None
    if model is not None and (
        not config.is_server_model_id(model)
        or any(provider.llm_api_key.get_secret_value() in model for provider in providers.values())
    ):
        model = None
    return {"default_provider": default, "default_model": model, "configured_providers": list(providers)}
