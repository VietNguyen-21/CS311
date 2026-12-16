"""Canonicalize an offline corpus and evaluate explicit pipeline variants."""

from __future__ import annotations

import re
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime
from importlib.util import find_spec
from typing import Any

from pydantic import AwareDatetime, TypeAdapter, ValidationError

from veribrief.core.config import Credentials
from veribrief.core.models import (
    Article,
    DigestRun,
    Profile,
    RunOptions,
    local_article_identity,
    stable_id,
    utcnow,
)
from veribrief.core.text import canonical_url, is_safe_article_url, sentences
from veribrief.ingestion.inputs import IngestionError, from_pasted_articles
from veribrief.rag.engine import run_rag
from veribrief.rag.pipeline import resolve_backend
from veribrief.rag.providers import ProviderSession

from ._result import publish
from .errors import InvalidServiceInput, ModelsUnavailable, WorkbenchError

_ARTICLE_ID = re.compile(r"[A-Za-z0-9_-]+")
_DATETIME = TypeAdapter(AwareDatetime)


def require_models(options: RunOptions, *, deployed: bool = False) -> None:
    needs_models = options.embedding == "sentence_transformer" or options.backend == "cross_encoder"
    if needs_models and (deployed or find_spec("sentence_transformers") is None):
        raise ModelsUnavailable


def _corpus_article(values: dict[str, Any], now: datetime) -> Article:
    if "content" not in values and isinstance(values.get("text"), str):
        values["content"] = values.pop("text")
    content = values.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError
    published_at = _DATETIME.validate_python(values.get("published_at", now))
    url = values.get("url")
    if not url:
        pasted = {"content": content, "title": values.get("title"), "published_at": published_at}
        batch, _ = from_pasted_articles([pasted], now=max(now, published_at))
        if not batch:
            raise ValueError
        article = batch[0]
        values.update(id=article.id, url=article.url, content=article.content, origin_type="paste")
        values.setdefault("title", article.title)
        values.setdefault("source", article.source)
    else:
        if not is_safe_article_url(url):
            raise ValueError
        origin = values.get("origin_type", "web")
        if origin in {"paste", "upload"}:
            values["id"], values["url"] = local_article_identity(origin, content)
        else:
            url = canonical_url(url)
            values["url"] = url
            values.setdefault("id", stable_id(url, "a_"))
        values.setdefault("title", (sentences(content) or [content.strip()])[0][:120])
        values.setdefault("source", "Corpus")
    values["published_at"] = published_at
    values.setdefault("fetched_at", now)
    return Article.model_validate(values)


def normalize_corpus(data: Any, now: datetime) -> list[Article]:
    raw = data
    if isinstance(data, dict):
        raw = data.get("articles", data.get("corpus"))
    if not isinstance(raw, list):
        raise InvalidServiceInput("invalid corpus")
    articles = []
    supplied_ids: set[str] = set()
    canonical_ids: set[str] = set()
    identities: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            raise InvalidServiceInput("invalid corpus article")
        if "id" in item:
            supplied_id = item["id"]
            if not isinstance(supplied_id, str) or not _ARTICLE_ID.fullmatch(supplied_id):
                raise InvalidServiceInput("invalid corpus article ID")
            if supplied_id in supplied_ids:
                raise InvalidServiceInput("duplicate corpus article ID")
            supplied_ids.add(supplied_id)
        try:
            article = _corpus_article(dict(item), now)
        except (ValueError, TypeError, IngestionError):
            raise InvalidServiceInput("invalid corpus article") from None
        if article.id in canonical_ids or article.url in identities:
            raise InvalidServiceInput("duplicate corpus article identity")
        canonical_ids.add(article.id)
        identities.add(article.url)
        if article.published_at <= now:
            articles.append(article)
    return articles


def _metrics(run: DigestRun, articles: list[Article]) -> dict[str, Any]:
    if run.status != "completed":
        raise RuntimeError("Offline evaluation did not complete")
    result = publish(run, articles)
    published = sum(len(item.claims) for item in result.items) if result.options.verify else 0
    supported = sum(claim.verdict == "supported" for item in result.items for claim in item.claims)
    contradicted = sum(len(item.contradicted_claims) for item in result.items)
    latency = float(result.metrics.get("duration_ms") or sum(t.duration_ms for t in result.trace))
    return {
        "status": result.status,
        "published": published,
        "published_claims": published,
        "supported": supported,
        "supported_claims": supported,
        "contradicted": contradicted,
        "contradicted_claims": contradicted,
        "withheld_items": sum(item.status == "withheld" for item in result.items),
        "items": len(result.items),
        "latency_ms": latency,
        "duration_ms": latency,
    }


def _options(articles: list[Article], now: datetime, overrides: dict[str, Any]) -> RunOptions:
    values: dict[str, Any] = {"dataset": "live", "backend": "local", "mode": "auto", "days": 90}
    values.update(overrides)
    if "as_of" not in values:
        values["as_of"] = max((article.published_at for article in articles), default=now)
    try:
        options = RunOptions.model_validate(values)
    except ValidationError:
        raise InvalidServiceInput("invalid run options") from None
    return options.model_copy(update={"as_of": min(now, options.as_of or now)})


def evaluate_variants(
    corpus: Any,
    profile: Profile,
    variants: list[tuple[str, dict[str, Any]]],
    provider_transport: Any = None,
    *,
    clock: Callable[[], datetime] = utcnow,
) -> list[dict[str, Any]]:
    now = clock().astimezone(UTC)
    articles = normalize_corpus(corpus, now)
    results = []
    credentials = Credentials()
    for name, overrides in variants:
        options = _options(articles, now, overrides)
        require_models(options)
        try:
            resolve_backend(options, credentials)
        except ValueError:
            raise WorkbenchError("option_unavailable") from None
        with closing(ProviderSession(credentials, transport=provider_transport)) as session:
            run = run_rag(articles, profile, options, credentials=credentials, session=session)
        results.append(
            {"name": name, "options": options.model_dump(mode="json"), "metrics": _metrics(run, articles)}
        )
    return results
