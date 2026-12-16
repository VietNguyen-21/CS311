"""Offline corpus/profile loading and the shared eval/ablate/experiment helper."""

from __future__ import annotations

import json
from contextlib import closing
from importlib.util import find_spec
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from veribrief.core.config import Credentials
from veribrief.core.models import Article, Profile, RunOptions, stable_id, utcnow
from veribrief.core.text import sentences
from veribrief.rag.engine import run_rag
from veribrief.rag.providers import ProviderSession
from veribrief.services import Workbench
from veribrief.services.dto import ProfileInput

_MODELS_MESSAGE = (
    "Sentence Transformers is not installed; sentence_transformer/cross_encoder needs "
    "the 'models' extra (uv sync --extra models)"
)


class CliUsageError(Exception):
    """Bad CLI input; mapped to exit code 2 with a constant message."""


class OptionUnavailableError(Exception):
    """Valid option whose optional dependency is missing; mapped to exit code 3."""


def _read_json(path: str | Path) -> Any:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except OSError:
        raise CliUsageError("input file could not be read") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise CliUsageError("input file is not valid JSON") from None


def _parse_profile_input(data: Any) -> ProfileInput:
    if isinstance(data, dict) and isinstance(data.get("profile"), dict) and "interests" not in data:
        data = data["profile"]
    try:
        return ProfileInput.model_validate(data)
    except ValidationError:
        raise CliUsageError("invalid profile") from None


def load_profile_input(path: str | Path) -> ProfileInput:
    return _parse_profile_input(_read_json(path))


def _parse_profile(data: Any) -> Profile:
    return _parse_profile_input(data).to_profile()


def load_profile(path: str | Path) -> Profile:
    return _parse_profile_input(_read_json(path)).to_profile()


def _parse_corpus(data: Any) -> list[Article]:
    if isinstance(data, dict):
        raw = data.get("articles") or data.get("corpus")
    else:
        raw = data
    if not isinstance(raw, list):
        raise CliUsageError("invalid corpus")
    articles: list[Article] = []
    for item in raw:
        if not isinstance(item, dict):
            raise CliUsageError("invalid corpus article")
        values = dict(item)
        if "content" not in values and isinstance(values.get("text"), str):
            values["content"] = values.pop("text")
        content = values.get("content")
        if not isinstance(content, str) or not content.strip():
            raise CliUsageError("invalid corpus article")
        article_id = values.get("id") or stable_id(str(values.get("url") or content), "a_")
        values["id"] = article_id
        if not values.get("url"):
            values["url"] = f"veribrief://paste/{article_id}"
            values.setdefault("origin_type", "paste")
        values.setdefault("title", (sentences(content) or [content.strip()])[0][:120])
        values.setdefault("source", "Corpus")
        values.setdefault("published_at", utcnow())
        try:
            articles.append(Article.model_validate(values))
        except ValidationError:
            raise CliUsageError("invalid corpus article") from None
    return articles


def load_corpus(path: str | Path) -> list[Article]:
    return _parse_corpus(_read_json(path))


def _require_models(options: RunOptions) -> None:
    if options.embedding == "sentence_transformer" or options.backend == "cross_encoder":
        if find_spec("sentence_transformers") is None:
            raise OptionUnavailableError(_MODELS_MESSAGE)


def _base_options(articles: list[Article], overrides: dict[str, Any] | None) -> RunOptions:
    values: dict[str, Any] = {"dataset": "live", "backend": "local", "mode": "auto", "days": 90}
    if articles:
        values["as_of"] = max(article.published_at for article in articles)
    if overrides:
        values.update(overrides)
    try:
        return RunOptions.model_validate(values)
    except ValidationError:
        raise CliUsageError("invalid run options") from None


def _metrics(run: Any, articles: list[Article]) -> dict[str, Any]:
    latency = float(run.metrics.get("duration_ms") or sum(t.duration_ms for t in run.trace))
    try:
        result = Workbench(dev_mode=True, deployed=False).brief_result(run, articles)
        published = sum(claim.published for item in result.items for claim in item.claims)
        supported = sum(claim.verdict == "supported" for item in result.items for claim in item.claims)
        contradicted = sum(len(item.contradicted_claims) for item in result.items)
        withheld = sum(item.status == "withheld" for item in result.items)
        item_count = len(result.items)
        latency = float(result.metrics.get("duration_ms") or latency)
    except Exception:  # failed/unmapped run: fall back to raw pipeline metrics
        published = int(run.metrics.get("published_claim_count") or 0)
        supported = int(run.metrics.get("supported_claim_count") or 0)
        contradicted = int(run.metrics.get("contradicted_claims") or 0)
        withheld = sum(item.status == "withheld" for item in run.items)
        item_count = len(run.items)
    return {
        "status": run.status,
        "published": published,
        "published_claims": published,
        "supported": supported,
        "supported_claims": supported,
        "contradicted": contradicted,
        "contradicted_claims": contradicted,
        "withheld_items": withheld,
        "items": item_count,
        "latency_ms": latency,
        "duration_ms": latency,
    }


def _run_one(
    articles: list[Article],
    profile: Profile,
    overrides: dict[str, Any] | None,
    provider_transport: Any = None,
) -> tuple[RunOptions, dict[str, Any]]:
    options = _base_options(articles, overrides)
    _require_models(options)
    credentials = Credentials()
    session = ProviderSession(credentials, transport=provider_transport)
    try:
        with closing(session):
            run = run_rag(articles, profile, options, credentials=credentials, session=session)
    except RuntimeError as exc:
        if "Sentence Transformers is not installed" in str(exc):
            raise OptionUnavailableError(_MODELS_MESSAGE) from None
        raise OptionUnavailableError("option unavailable") from None
    except ValueError:
        raise OptionUnavailableError("option unavailable") from None
    return options, _metrics(run, articles)


def _run_variants(
    articles: list[Article],
    profile: Profile,
    variants: list[tuple[str, dict[str, Any]]],
    provider_transport: Any = None,
) -> list[dict[str, Any]]:
    """The single loop shared by eval, ablate and experiment."""
    results = []
    for name, overrides in variants:
        options, metrics = _run_one(articles, profile, overrides, provider_transport)
        results.append(
            {"name": name, "options": options.model_dump(mode="json"), "metrics": metrics}
        )
    return results


def _parse_variants(raw: Any) -> list[tuple[str, dict[str, Any]]]:
    if not isinstance(raw, list) or not raw:
        raise CliUsageError("invalid experiment config")
    variants: list[tuple[str, dict[str, Any]]] = []
    for index, entry in enumerate(raw):
        if not isinstance(entry, dict):
            raise CliUsageError("invalid experiment config")
        item = dict(entry)
        name = item.pop("name", None) or item.pop("label", None) or f"variant_{index}"
        if isinstance(item.get("options"), dict):
            nested = item.pop("options")
            item = {**nested, **item}
        variants.append((str(name), item))
    return variants


def _resolve(config_path: str | Path, value: Any) -> Path:
    candidate = Path(str(value))
    if candidate.is_absolute() or candidate.exists():
        return candidate
    return Path(config_path).parent / candidate


def _load_experiment(
    config_path: str | Path, corpus_arg: str | None, profile_arg: str | None
) -> tuple[list[Article], Profile, list[tuple[str, dict[str, Any]]]]:
    data = _read_json(config_path)
    variants_raw = corpus_data = profile_data = None
    corpus_file = profile_file = None
    if isinstance(data, list):
        variants_raw = data
    elif isinstance(data, dict):
        for key in ("variants", "experiments", "runs", "options"):
            if isinstance(data.get(key), list):
                variants_raw = data[key]
                break
        if isinstance(data.get("corpus"), (list, dict)):
            corpus_data = data["corpus"]
        elif isinstance(data.get("articles"), list):
            corpus_data = data["articles"]
        if isinstance(data.get("profile"), dict):
            profile_data = data["profile"]
        corpus_file = data.get("corpus_path") or data.get("corpus_file")
        profile_file = data.get("profile_path") or data.get("profile_file")
    else:
        raise CliUsageError("invalid experiment config")
    if variants_raw is None:
        raise CliUsageError("invalid experiment config")
    if corpus_arg:
        articles = load_corpus(corpus_arg)
    elif corpus_data is not None:
        articles = _parse_corpus(corpus_data)
    elif corpus_file:
        articles = load_corpus(_resolve(config_path, corpus_file))
    else:
        raise CliUsageError("experiment needs a corpus (--corpus or config corpus)")
    if profile_arg:
        profile = load_profile(profile_arg)
    elif profile_data is not None:
        profile = _parse_profile(profile_data)
    elif profile_file:
        profile = load_profile(_resolve(config_path, profile_file))
    else:
        raise CliUsageError("experiment needs a profile (--profile or config profile)")
    return articles, profile, _parse_variants(variants_raw)


def cmd_eval(args: Any, provider_transport: Any = None) -> int:
    articles = load_corpus(args.corpus)
    profile = load_profile(args.profile)
    (result,) = _run_variants(articles, profile, [("baseline", {})], provider_transport)
    print(json.dumps(result["metrics"], ensure_ascii=False, indent=2))
    return 0


def cmd_ablate(args: Any, provider_transport: Any = None) -> int:
    articles = load_corpus(args.corpus)
    profile = load_profile(args.profile)
    variants = [("baseline", {}), ("ablated", {args.toggle: False})]
    baseline, ablated = _run_variants(articles, profile, variants, provider_transport)
    payload = {
        "toggle": args.toggle,
        "baseline": baseline["metrics"],
        "toggled": ablated["metrics"],
        "ablated": ablated["metrics"],
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_experiment(args: Any, provider_transport: Any = None) -> int:
    articles, profile, variants = _load_experiment(args.config, args.corpus, args.profile)
    results = _run_variants(articles, profile, variants, provider_transport)
    print(json.dumps({"results": results}, ensure_ascii=False, indent=2, default=str))
    return 0
