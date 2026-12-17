"""Offline corpus/profile loading and the shared eval/ablate/experiment helper."""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from veribrief.core.models import Profile
from veribrief.services.dto import ProfileInput
from veribrief.services.errors import InvalidServiceInput as CliUsageError
from veribrief.services.evaluate import evaluate_variants, normalize_corpus
from veribrief.services.retrieval_eval import compare_retrieval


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
) -> tuple[Any, Profile, list[tuple[str, dict[str, Any]]]]:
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
        corpus = _read_json(corpus_arg)
    elif corpus_data is not None:
        corpus = corpus_data
    elif corpus_file:
        corpus = _read_json(_resolve(config_path, corpus_file))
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
    return corpus, profile, _parse_variants(variants_raw)


def cmd_eval(args: Any, provider_transport: Any, clock: Callable[[], datetime]) -> int:
    if args.retrieval_vi_en:
        if args.corpus or args.profile:
            raise CliUsageError("Hãy chạy bộ đánh giá Việt–Anh riêng, không kèm --corpus hoặc --profile.")
        data = _read_json(Path(__file__).with_name("retrieval_vi_en.json"))
        metrics = compare_retrieval(normalize_corpus(data, clock()), data["queries"])
        print(json.dumps(metrics, ensure_ascii=False, indent=2))
        return 0
    if not args.corpus or not args.profile:
        raise CliUsageError("Hãy cung cấp cả --corpus và --profile để đánh giá bộ tài liệu riêng.")
    corpus = _read_json(args.corpus)
    profile = load_profile(args.profile)
    (result,) = evaluate_variants(corpus, profile, [("baseline", {})], provider_transport, clock=clock)
    print(json.dumps(result["metrics"], ensure_ascii=False, indent=2))
    return 0


def cmd_ablate(args: Any, provider_transport: Any, clock: Callable[[], datetime]) -> int:
    corpus = _read_json(args.corpus)
    profile = load_profile(args.profile)
    variants = [("baseline", {}), ("ablated", {args.toggle: False})]
    baseline, ablated = evaluate_variants(corpus, profile, variants, provider_transport, clock=clock)
    payload = {
        "toggle": args.toggle,
        "baseline": baseline["metrics"],
        "toggled": ablated["metrics"],
        "ablated": ablated["metrics"],
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_experiment(args: Any, provider_transport: Any, clock: Callable[[], datetime]) -> int:
    corpus, profile, variants = _load_experiment(args.config, args.corpus, args.profile)
    results = evaluate_variants(corpus, profile, variants, provider_transport, clock=clock)
    print(json.dumps({"results": results}, ensure_ascii=False, indent=2, default=str))
    return 0
