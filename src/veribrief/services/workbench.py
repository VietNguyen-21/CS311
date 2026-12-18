"""Shared application entry point for request validation, ingestion and briefing."""

from __future__ import annotations

import re
import time
from asyncio import CancelledError
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractContextManager, ExitStack, closing
from datetime import UTC, datetime
from importlib.metadata import version
from typing import Any, Literal
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from pydantic import ValidationError

from veribrief.core import net
from veribrief.core.config import LLM_ENDPOINT_PATTERN, LLM_MODEL_PATTERN, Credentials, server_llm_providers
from veribrief.core.models import Article, DigestRun, Trace, public_run, utcnow
from veribrief.core.text import is_safe_article_url, normalize, suspicious
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.rag.decisions import DecisionEngine
from veribrief.rag.pipeline import NODE_NAMES, PROMPT_VERSION, Pipeline, resolve_backend
from veribrief.rag.providers import ProviderError, ProviderSession
from veribrief.rag.retrieval import allowed_for_profile
from veribrief.storage.base import Repository
from veribrief.storage.memory import MemoryRepository

from ._ingest import (
    WARNING_MESSAGES,
    BriefCorpus,
    UploadPart,
    ingest_source,
    ingest_url,
    prepare_local_inputs,
    read_brief_corpus,
)
from ._result import brief_result, publish, result_from_published
from ._sse import SSEBridge, SSEEvent, SSEStream, elapsed_ms, error_events, stream_sse
from .discover import discover, load_selected_articles, retrieve_candidates
from .dto import (
    DEV_OPTIONS,
    BriefOptions,
    BriefRequest,
    BriefResult,
    DiscoverParams,
    DiscoverResponse,
    RetrieveHit,
    RetrieveRequest,
    RetrieveResponse,
    RunMode,
    SourceView,
    WebInput,
)
from .errors import WorkbenchError
from .evaluate import require_models

_KEY = re.compile(r"[ -~]{16,512}")
_TRANSLATION_WARNING = "translation_requires_byok"
_STRUCTURAL_FIELDS = {
    "backend",
    "content_kind",
    "dataset",
    "embedding",
    "match_tier",
    "mode",
    "origin_type",
    "run_id",
    "run_mode",
    "stage",
    "status",
    "verdict",
    "verification_backend",
}


def validate_byok_key(key: str) -> None:
    if not _KEY.fullmatch(key):
        raise WorkbenchError("invalid_llm_endpoint")


def _redactor(*providers: Credentials) -> Callable[[str], str]:
    secrets = {secret for provider in providers if provider.has_llm for secret in provider.llm_secrets}
    if not secrets:
        return lambda value: value
    pattern = re.compile("|".join(re.escape(secret) for secret in sorted(secrets, key=len, reverse=True)))
    return lambda value: pattern.sub("[REDACTED]", value)


def _redact_values(value: Any, redact: Callable[[str], str]) -> Any:
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, list):
        return [_redact_values(item, redact) for item in value]
    if isinstance(value, dict):
        fields = {}
        for key, item in value.items():
            redacted = _redact_values(item, redact)
            if redact(key) != key or (key in _STRUCTURAL_FIELDS and redacted != item):
                raise WorkbenchError("internal_error")
            fields[key] = redacted
        url = value.get("url")
        if isinstance(url, str) and fields["url"] != url and not is_safe_article_url(fields["url"]):
            fields["url"] = "https://redacted.invalid/"
        return fields
    return value


def _server_credentials(
    options: BriefOptions, settings: tuple[str, dict[str, Credentials]] | None = None,
) -> tuple[Credentials, tuple[Credentials, ...]]:
    default, providers = ("local", {}) if options.provider == "local" else settings or server_llm_providers()
    provider = options.provider or default
    if provider == "local":
        if options.model is not None:
            raise WorkbenchError("invalid_request", status=400)
        return Credentials(), ()
    credentials = providers.get(provider)
    if credentials is None:
        raise WorkbenchError("option_unavailable", message="The server AI provider is not configured.")
    if options.model is not None:
        credentials = credentials.model_copy(update={"llm_model": options.model, "llm_large_model": options.model})
    if options.provider is not None or options.model is not None:
        return credentials, ()
    fallbacks = tuple(config for name, config in providers.items() if name != provider)
    return credentials, fallbacks


class Workbench:
    def __init__(
        self,
        repository: Repository | None = None,
        *,
        repository_scope: Literal["reader", "user"] | None = None,
        anonymous_dev_store: Callable[[], AbstractContextManager[Repository]] | None = None,
        dev_mode: bool = False,
        deployed: bool = False,
        fetcher_factory: Callable[[], SafeFetcher] = SafeFetcher,
        provider_transport=None,
        clock: Callable[[], datetime] = utcnow,
        run_timeout_s: float = 55.0,
        keepalive_s: float = 15.0,
    ):
        if run_timeout_s <= 0 or keepalive_s <= 0:
            raise ValueError("Run timeout and keepalive interval must be positive")
        self.repository = repository if repository is not None else MemoryRepository(clock=clock)
        self.repository_scope = repository_scope
        self.anonymous_dev_store = anonymous_dev_store
        self.dev_mode = dev_mode
        self.deployed = deployed
        self.fetcher_factory = fetcher_factory
        self.provider_transport = provider_transport
        self.clock = clock
        self.run_timeout_s = run_timeout_s
        self.keepalive_s = keepalive_s

    def credentials_from_headers(self, headers: Mapping[str, str], *, require_key: bool = False) -> Credentials:
        values = {name.lower(): value for name, value in headers.items()}
        key = values.get("x-llm-api-key")
        endpoint = values.get("x-llm-base-url")
        model = values.get("x-llm-model")
        if key is None:
            if require_key:
                raise WorkbenchError("byok_required", message="The BYOK probe needs X-LLM-Api-Key.")
            if endpoint is not None or model is not None:
                raise WorkbenchError("invalid_llm_endpoint")
            return Credentials()
        validate_byok_key(key)
        if model is not None and not LLM_MODEL_PATTERN.fullmatch(model):
            raise WorkbenchError("invalid_request")
        fields = {}
        try:
            if endpoint is not None:
                parts = urlsplit(endpoint)
                if (
                    not LLM_ENDPOINT_PATTERN.fullmatch(endpoint)
                    or parts.username is not None
                    or (parts.port is not None and parts.port == 0)
                ):
                    raise ValueError
                fields["llm_base_url"] = Credentials.valid_endpoint(endpoint)
            default = Credentials.model_fields["llm_base_url"].default
            parsed_endpoint = httpx.URL(fields.get("llm_base_url", default))
            if self.deployed:
                net.resolve_public_host(parsed_endpoint.raw_host.decode("ascii"))
            if model is not None:
                fields["llm_model"] = model
        except Exception:
            raise WorkbenchError("invalid_llm_endpoint") from None
        return Credentials(llm_api_key=key, **fields)

    def probe_byok(self, headers: Mapping[str, str]) -> dict:
        credentials = self.credentials_from_headers(headers, require_key=True)
        endpoint = httpx.URL(credentials.llm_base_url)
        host = endpoint.raw_host.decode("ascii")
        model = credentials.llm_model
        redact = _redactor(credentials)
        started = time.monotonic()
        if host != redact(host) or model != redact(model):
            return {"ok": False, "reason": "bad_response", "latency_ms": elapsed_ms(started)}
        with closing(ProviderSession(
            credentials, transport=self.provider_transport,
            resolver=net.resolve_public_host if self.deployed else None,
        )) as session:
            listed, reason = session.probe()
        latency = elapsed_ms(started)
        if reason is not None:
            return {"ok": False, "reason": reason, "latency_ms": latency}
        return {"ok": True, "provider_host": host, "model": model, "model_listed": listed, "latency_ms": latency}

    def discover(self, params: DiscoverParams) -> DiscoverResponse:
        return discover(self.repository, params, now=self.clock(), signed_in=self.repository_scope == "user")

    def retrieve(self, request: RetrieveRequest, headers: Mapping[str, str]) -> RetrieveResponse:
        credentials = self.credentials_from_headers(headers)
        settings = server_llm_providers()
        fallbacks = ()
        if not credentials.has_llm:
            credentials, fallbacks = _server_credentials(BriefOptions(), settings)
        redact = _redactor(credentials, *settings[1].values())
        profile, candidates, cards = retrieve_candidates(
            self.repository, request, now=self.clock(), signed_in=self.repository_scope == "user",
        )
        reranked = credentials.has_llm and bool(candidates)
        local_scores = {card.article_id: card.score for card in cards}
        ranks = {}
        if reranked:
            primary, *backups = [
                provider.model_copy(update={"request_timeout": min(provider.request_timeout, 8)})
                for provider in (credentials, *fallbacks)
            ]
            rank_profile = profile if request.topic != "all" else {
                "interests": [], "excluded_topics": profile.excluded_topics, "description": profile.description,
            }
            try:
                with closing(ProviderSession(
                    primary, transport=self.provider_transport, fallbacks=backups, deadline=time.monotonic() + 20,
                    resolver=net.resolve_public_host if self.deployed else None,
                )) as session:
                    session.max_calls = session.max_structured_attempts
                    ranks = {row["article_id"]: row for row in DecisionEngine("llm", session, primary).rank(
                        rank_profile, candidates, local_scores, query=request.query, excerpt_chars=500,
                    )}
            except ProviderError as error:
                raise WorkbenchError("provider_error", status=502, error_kind=error.kind, stage="rerank") from None
            # A stable sort preserves the local score, date and ID tie-breaks from step 1.
            cards.sort(key=lambda card: -ranks[card.article_id]["score"])
        hits = []
        for card in cards[:request.options.limit]:
            rank = ranks.get(card.article_id)
            if rank is None:
                reason = "Local match: " + (
                    ", ".join(card.matched_keywords[:5]) or "BM25 + LSA similarity to the query"
                )
            else:
                reason = normalize(rank["reason"])[:300]
                if suspicious(reason) or reason != redact(reason):
                    reason = "Relevant to the query."
            data = card.model_dump()
            if rank is not None:
                data["score"] = rank["score"]
            hits.append(RetrieveHit(
                **data, reason=reason, local_score=card.score, rerank_score=rank["score"] if rank else None,
            ))
        response = RetrieveResponse(
            query=request.query, run_mode="byok" if credentials.has_llm else "local", reranked=reranked,
            candidates_considered=len(candidates), items=hits,
        )
        return RetrieveResponse.model_validate(_redact_values(response.model_dump(), redact))

    def stream_brief(
        self, request: BriefRequest, headers: Mapping[str, str], uploads: Sequence[UploadPart] = ()
    ) -> SSEStream:
        """Validate eagerly so callers can select the HTTP status before streaming."""
        supplied = request.options.model_fields_set
        if {"provider", "model"} & supplied and any(name.lower() == "x-llm-api-key" for name in headers):
            raise WorkbenchError("invalid_request", status=400)
        credentials = self.credentials_from_headers(headers)
        dev_options = request.workspace == "dev" or bool(supplied & DEV_OPTIONS)
        if not self.dev_mode and dev_options:
            raise WorkbenchError("option_not_allowed")
        dev_run = dev_options or credentials.has_llm
        now = self.clock().astimezone(UTC)
        web_inputs = tuple(item for item in request.inputs if isinstance(item, WebInput))
        if not credentials.has_llm and any(item.crawl == "llm" for item in web_inputs):
            raise WorkbenchError("byok_required")
        fallbacks: tuple[Credentials, ...] = ()
        if not credentials.has_llm:
            credentials, fallbacks = _server_credentials(request.options)
        options = request.options.to_run_options(now)
        profile = request.profile.to_profile()
        selected = []
        if request.article_ids:
            as_of = min(now, options.as_of or now)
            selected, days = load_selected_articles(
                self.repository, profile, request.article_ids, now=now, as_of=as_of, days=options.days,
            )
            top_k = options.top_k
            if "top_k" not in supplied:
                top_k = max(5, len(selected)) if request.inputs else len(selected)
            options = options.model_copy(update={"as_of": as_of, "days": days, "top_k": top_k})
        require_models(options, deployed=self.deployed)
        try:
            mode, backend, verifier = resolve_backend(options, credentials)
        except ValueError:
            raise WorkbenchError("option_unavailable") from None
        articles, warnings = prepare_local_inputs(request, uploads, now)
        # Local inputs are already normalized; an empty result is a pre-stream error.
        # Web fetches happen during ingest, so their failures still stream warnings first.
        if not articles and not web_inputs and not selected:
            raise WorkbenchError("no_articles")
        host = httpx.URL(credentials.llm_base_url).raw_host.decode("ascii") if credentials.has_llm else None
        redact = _redactor(credentials, *fallbacks)
        run_id = "run_" + uuid4().hex[:16]
        if redact(run_id) != run_id:
            raise WorkbenchError("internal_error")
        run = DigestRun(
            run_id=run_id,
            created_at=now,
            profile=profile,
            options=options,
            workspace="dev" if dev_run else "user",
            mode=mode,
            backend=backend,
            verification_backend=verifier,
            prompt_version=PROMPT_VERSION,
            pipeline_version=version("veribrief"),
            llm_provider_host=host if host and ":" not in host else None,
            llm_model=credentials.llm_model if credentials.has_llm else None,
        )
        if selected and not web_inputs:
            corpus = BriefCorpus([], {})
        else:
            corpus = self._read_corpus(run, web_inputs, on_demand=bool(selected))
        fallback = run.model_copy(deep=True)

        def work(bridge: SSEBridge, started: float) -> None:
            self._work(
                bridge, run, credentials, web_inputs, articles, warnings, corpus, started,
                selected=selected, fallbacks=fallbacks, redact=redact, cancellation_snapshot=fallback,
            )

        def save(snapshot: DigestRun | None, cancelled: bool, started: float) -> None:
            dev_store = self.anonymous_dev_store if dev_run else None
            if self.repository_scope == "reader" and dev_store is None:
                return
            if cancelled:
                if snapshot is None:
                    snapshot = self._snapshot(fallback, redact)
                snapshot = snapshot.model_copy(update={"status": "cancelled", "error": "Run cancelled"})
                snapshot.metrics = snapshot.metrics | {"duration_ms": elapsed_ms(started)}
            if snapshot is None:
                raise WorkbenchError("internal_error")
            if dev_store is None:
                self.repository.save_run(snapshot)
            else:
                with dev_store() as repository:
                    repository.save_run(snapshot)

        return stream_sse(run.run_id, self.clock, self.run_timeout_s, self.keepalive_s, work, save)

    def _read_corpus(
        self, run: DigestRun, web_inputs: Sequence[WebInput], *, on_demand: bool = False,
    ) -> BriefCorpus:
        try:
            return read_brief_corpus(self.repository, run, web_inputs, shared_presets=self.repository_scope is not None)
        except Exception:
            if on_demand or self.repository_scope is not None:
                raise WorkbenchError("storage_unavailable") from None
            raise

    def brief_result(self, run: DigestRun, articles: Sequence[Article] | None = None) -> BriefResult:
        """Build the same projection for a completed run loaded from storage."""
        mode: RunMode = "byok" if run.llm_provider_host or run.mode == "live" else "local"
        return brief_result(
            run,
            self.repository.articles(run.options.dataset) if articles is None else articles,
            run_mode=mode,
            allow_expired=articles is None,
        )

    def _work(
        self,
        bridge: SSEBridge,
        run: DigestRun,
        credentials: Credentials,
        web_inputs: Sequence[WebInput],
        articles: list[Article],
        warnings: list[str],
        corpus: BriefCorpus,
        started: float,
        *,
        selected: list[Article],
        fallbacks: tuple[Credentials, ...],
        redact: Callable[[str], str],
        cancellation_snapshot: DigestRun,
    ) -> None:
        def record_failover(credentials: Credentials, count: int) -> None:
            # Publish only run metadata so the reader can save it if the request outlives cleanup.
            snapshot = cancellation_snapshot.model_copy(update={
                "llm_provider_host": credentials.llm_provider_host,
                "llm_model": credentials.llm_model,
                "metrics": cancellation_snapshot.metrics | {"llm_failovers": count},
            })
            bridge.snapshot = self._snapshot(snapshot, redact)

        stage = "ingest"
        terminal = ()
        try:
            with closing(ProviderSession(
                credentials, transport=self.provider_transport,
                resolver=net.resolve_public_host if self.deployed else None,
                deadline=bridge.deadline, cancel=bridge.cancel_event, fallbacks=fallbacks,
                on_failover=record_failover,
            )) as session:
                articles = self._ingest(bridge, run, web_inputs, articles, warnings, corpus, session, selected=selected)
                if bridge.stopped():
                    return
                stage = None
                pipeline = Pipeline(
                    articles, run.profile, run.options, credentials, session=session, preserve_input_ids=bool(selected),
                )
                pipeline.run.run_id = run.run_id
                pipeline.run.workspace = run.workspace
                pipeline.run.created_at = run.created_at
                pipeline.run.llm_provider_host = run.llm_provider_host
                pipeline.run.llm_model = run.llm_model
                pipeline.run.trace = run.trace
                run = pipeline.run
                terminal = self._drive(bridge, pipeline, articles, warnings, credentials.has_llm, redact)
                run = pipeline.run
        except CancelledError:
            bridge.cancel()
        except WorkbenchError as error:
            terminal = error_events(error, started, stage)
        except ProviderError as error:
            terminal = error_events(WorkbenchError("provider_error", error_kind=error.kind), started, stage)
        except Exception:
            terminal = error_events(WorkbenchError("internal_error"), started, stage)
        finally:
            if bridge.stopped() or run.status == "cancelled":
                run.status = "cancelled"
                run.error = "Run cancelled"
            elif terminal and terminal[0][0] == "error":
                run.status = "failed"
                run.error = terminal[0][1]["error"]["message"]
            run.metrics.setdefault("duration_ms", elapsed_ms(started))
            try:
                bridge.snapshot = run if terminal and terminal[0][0] == "result" else self._snapshot(run, redact)
            except Exception:
                terminal = error_events(WorkbenchError("internal_error"), started)
            if terminal and not bridge.stopped():
                bridge.queue.put(terminal)

    def _ingest(
        self,
        bridge: SSEBridge,
        run: DigestRun,
        web_inputs: Sequence[WebInput],
        articles: list[Article],
        warnings: list[str],
        corpus: BriefCorpus,
        session: ProviderSession,
        *,
        selected: Sequence[Article],
    ) -> list[Article]:
        started = time.monotonic()
        bridge.emit("node_started", node="ingest", round=None)
        skipped_short = 0
        skipped_future = 0
        corpus_fallbacks = 0
        if not bridge.stopped() and web_inputs:
            with ExitStack() as stack:
                fetcher = None
                for item in web_inputs:
                    for entry in item.sources or item.urls or ():
                        if bridge.stopped():
                            return []
                        corpus_missed = False
                        if not isinstance(entry, str):
                            batch = corpus.presets.get((entry.kind, entry.locator))
                            if batch:
                                source_ids = run.profile.filters.source_ids
                                if not source_ids or batch[0].source_id in source_ids:
                                    articles.extend(batch)
                                continue
                            if batch is not None:
                                corpus_missed = True
                        if fetcher is None:
                            fetcher = stack.enter_context(closing(self.fetcher_factory()))
                        if isinstance(entry, str):
                            try:
                                batch, notes = ingest_url(
                                    fetcher, entry, item.crawl, session, run.created_at,
                                    deadline=bridge.deadline, cancel=bridge.cancel_event,
                                    respect_robots=item.respect_robots,
                                )
                            except ProviderError as error:
                                self._record_ingest(
                                    bridge, run, started, status="failed",
                                    message="Stage failed; no verified brief was published", error=error,
                                )
                                raise
                            articles.extend(batch)
                            warnings.extend(notes)
                        else:
                            batch, notes = ingest_source(
                                fetcher, entry.to_source(), run.created_at,
                                deadline=bridge.deadline, cancel=bridge.cancel_event,
                                respect_robots=item.respect_robots,
                            )
                            articles.extend(batch)
                            if batch:
                                if corpus_missed:
                                    corpus_fallbacks += 1
                                skipped_short += notes.count("content_too_short")
                                skipped_future += notes.count("future_dated")
                                warnings.extend(
                                    code for code in notes
                                    if code not in {"content_too_short", "future_dated"}
                                )
                            else:
                                if corpus_missed:
                                    warnings.append("corpus_miss")
                                warnings.extend(notes)
        by_id = {article.id: article for article in selected}
        seen_content = {normalize(article.content) for article in selected}
        for article in articles:
            content = normalize(article.content)
            if content not in seen_content:
                by_id.setdefault(article.id, article)
                seen_content.add(content)
        message = f"Ingested {len(by_id)} articles"
        if selected:
            message += f"; {len(selected)} selected from the corpus"
        if skipped_short:
            message += f"; {skipped_short} short item{'s' if skipped_short != 1 else ''} skipped"
        if skipped_future:
            message += (
                f"; {skipped_future} future-dated item{'s' if skipped_future != 1 else ''} skipped"
            )
        if corpus_fallbacks:
            message += f"; {corpus_fallbacks} corpus fallback{'s' if corpus_fallbacks != 1 else ''}"
        self._record_ingest(
            bridge, run, started, status="ok" if by_id else "failed",
            message=message,
        )
        for warning in warnings:
            self._warning(bridge, warning, stage="ingest")
        if bridge.stopped():
            return []
        if not by_id:
            raise WorkbenchError("no_articles")
        return self._select_articles(run, by_id, corpus.articles)

    def _record_ingest(
        self, bridge: SSEBridge, run: DigestRun, started: float, *,
        status: str, message: str, error: ProviderError | None = None,
    ) -> None:
        trace = Trace(
            stage="ingest",
            status=status,
            timestamp=self.clock(),
            duration_ms=elapsed_ms(started),
            message=message,
            code="provider_error" if error is not None else None,
            error_kind=error.kind if error is not None else None,
        )
        run.trace.append(trace)
        bridge.emit(
            "node_finished", node="ingest", round=None, **trace.model_dump(exclude={"stage", "timestamp"})
        )

    def _select_articles(
        self, run: DigestRun, supplied: dict[str, Article], stored_articles: Sequence[Article],
    ) -> list[Article]:
        profile = run.profile
        if run.options.dataset == "live":
            candidates = (article for article in supplied.values() if allowed_for_profile(article, profile, supplied=True))
        else:
            source_ids = profile.filters.source_ids
            candidates = (
                article for article in stored_articles
                if article.id not in supplied and (not source_ids or article.source_id in source_ids)
                and allowed_for_profile(article, profile)
            )
        now = min(run.created_at, run.options.as_of or run.created_at)
        return [article for article in candidates if article.published_at <= now]

    @staticmethod
    def _warning(bridge: SSEBridge, code: str, *, stage: str) -> None:
        bridge.emit(
            "warning",
            code=code,
            message=WARNING_MESSAGES.get(code, "Skipped an invalid article."),
            stage=stage,
        )

    def _drive(
        self,
        bridge: SSEBridge,
        pipeline: Pipeline,
        articles: Sequence[Article],
        warnings: list[str],
        has_llm: bool,
        redact: Callable[[str], str],
    ) -> tuple[SSEEvent, ...]:
        run = pipeline.run
        run_mode = "byok" if has_llm else "local"
        error = None
        with closing(pipeline.stream()) as stream:
            for event in stream:
                if bridge.stopped():
                    return ()
                kind = event["event"]
                if kind == "run_started":
                    bridge.emit(
                        kind,
                        run_mode=run_mode,
                        input_articles=len(articles),
                        nodes=["ingest", *NODE_NAMES],
                        backend=run.backend,
                        verification_backend=run.verification_backend,
                    )
                    if run.options.translate and not has_llm:
                        self._warning(bridge, _TRANSLATION_WARNING, stage="finalize")
                        warnings.append(_TRANSLATION_WARNING)
                elif kind in {"node_started", "node_finished", "warning"}:
                    self._emit_progress(bridge, kind, event, redact)
                elif kind == "error":
                    error = event["error"]
                if bridge.stopped():
                    return ()
        run.warnings = list(
            dict.fromkeys(
                [
                    *(WARNING_MESSAGES.get(code, code) for code in warnings),
                    *run.warnings,
                ]
            )
        )
        done = ("done", {"status": run.status, "duration_ms": run.metrics.get("duration_ms", 0.0)})
        if run.status == "completed":
            snapshot = self._snapshot(publish(run, articles), redact)
            sources = [article.model_copy(update={"id": redact(article.id)}) for article in articles]

            def redact_source(source: SourceView) -> SourceView:
                data = _redact_values(source.model_dump(exclude={"article_id"}), redact)
                return SourceView(article_id=source.article_id, **data)

            result = result_from_published(
                snapshot, sources, run_mode=run_mode, redact_source=redact_source,
            )
            pipeline.run = snapshot
            return ("result", result.model_dump(mode="json")), done
        error = error or WorkbenchError("internal_error").envelope()["error"]
        error = {**error, "message": redact(error["message"]), "stage": error.get("stage")}
        return ("error", {"error": error}), done

    @staticmethod
    def _emit_progress(bridge: SSEBridge, kind: str, event: dict, redact: Callable[[str], str]) -> None:
        if kind == "warning":
            if event["message"].startswith("Vietnamese translation requires an LLM API key"):
                return
            bridge.emit(kind, code=event["code"], message=redact(event["message"]), stage=event.get("stage"))
        else:
            fields = {"node": event["node"], "round": event.get("round")}
            if kind == "node_finished":
                fields.update(
                    status=event["status"], duration_ms=event["duration_ms"], message=redact(event["message"])
                )
                if "error_kind" in event:
                    fields.update(code=event["code"], error_kind=event["error_kind"])
            bridge.emit(kind, **fields)

    @staticmethod
    def _snapshot(run: DigestRun, redact: Callable[[str], str]) -> DigestRun:
        snapshot = public_run(run)
        data = snapshot.model_dump()
        host = snapshot.llm_provider_host
        if host is not None and host != redact(host):
            data["llm_provider_host"] = None
        data = _redact_values(data, redact)
        try:
            return DigestRun.model_validate(data)
        except ValidationError:
            # A redaction can invalidate a typed field. Keep only safe terminal metadata.
            data.update(items=[], trace=[], warnings=[], usage=[], llm_model=None, llm_provider_host=None)
            data["profile"] = {"id": "redacted", "name": "Redacted", "interests": ["Redacted"]}
            data["error"] = redact(run.error) if run.error else None
            return DigestRun.model_validate(data)
