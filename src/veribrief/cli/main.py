"""Thin CLI adapter: parse arguments, call ``services``, print results.

BYOK material comes only from ``--llm-base-url``/``--llm-model`` plus the
environment variable named by ``--llm-key-env``. The CLI never reads ``.env``
files, never calls ``Credentials.from_env()`` and never prints the key.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from pydantic import ValidationError

from veribrief.core.config import data_directory
from veribrief.core.models import utcnow
from veribrief.services import (
    BriefRequest,
    BriefResult,
    UploadPart,
    Workbench,
    WorkbenchError,
    export_json,
    export_markdown,
)
from veribrief.services.annotations import add_annotation, list_annotations
from veribrief.services.refresh import build_fetcher, refresh_with_fetcher
from veribrief.services.seed_sources import seed_default_sources
from veribrief.services.workbench import validate_byok_key
from veribrief.storage.sqlite import SQLiteRepository

from .evaluate import (
    CliUsageError,
    cmd_ablate,
    cmd_eval,
    cmd_experiment,
    load_profile_input,
)

_INTERNAL = "error: internal_error: Unexpected error."


@dataclass(frozen=True)
class _Context:
    provider_transport: Any = None
    fetcher_factory: Callable[[], Any] | None = None
    clock: Callable[[], datetime] | None = None


def _repo_path(args: Any) -> Path:
    db = getattr(args, "db", None)
    path = Path(db) if db else data_directory() / "veribrief.sqlite"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        raise CliUsageError("database path could not be created") from None
    return path


def _workbench(repo: Any, ctx: _Context) -> Workbench:
    kwargs: dict[str, Any] = {}
    if ctx.fetcher_factory is not None:
        kwargs["fetcher_factory"] = ctx.fetcher_factory
    if ctx.provider_transport is not None:
        kwargs["provider_transport"] = ctx.provider_transport
    if ctx.clock is not None:
        kwargs["clock"] = ctx.clock
    return Workbench(repo, dev_mode=True, deployed=False, **kwargs)


def _now(ctx: _Context) -> datetime:
    return ctx.clock() if ctx.clock is not None else utcnow()


def _headers(args: Any) -> dict[str, str]:
    headers: dict[str, str] = {}
    key_env = getattr(args, "llm_key_env", None)
    key = os.environ.get(key_env) if key_env else None
    if key_env and key is None:
        raise CliUsageError("missing LLM key environment variable")
    if key is not None:
        validate_byok_key(key)
        headers["X-LLM-Api-Key"] = key
    if getattr(args, "llm_base_url", None):
        headers["X-LLM-Base-URL"] = args.llm_base_url
    if getattr(args, "llm_model", None):
        headers["X-LLM-Model"] = args.llm_model
    return headers


def _build_inputs(values: list[str]) -> tuple[list[dict[str, Any]], list[UploadPart]]:
    inputs: list[dict[str, Any]] = []
    uploads: list[UploadPart] = []
    urls: list[str] = []
    for value in values:
        parts = urlsplit(value)
        if parts.scheme in {"http", "https"} and parts.netloc:
            urls.append(value)
            continue
        if "://" in value:
            raise CliUsageError("invalid input")
        path = Path(value)
        suffix = path.suffix.lower()
        if suffix not in {".txt", ".md"}:
            raise CliUsageError("input must be a .txt/.md file or URL")
        try:
            data = path.read_bytes()
        except OSError:
            raise CliUsageError("input file could not be read") from None
        field = f"file{len(uploads)}"
        mime = "text/markdown" if suffix == ".md" else "text/plain"
        uploads.append(UploadPart(field, path.name, mime, data))
        inputs.append({"origin_type": "upload", "file_field": field})
    for start in range(0, len(urls), 10):
        inputs.append({"origin_type": "web", "urls": urls[start : start + 10], "crawl": "fetch"})
    return inputs, uploads


def _parse_frame(frame: str) -> tuple[str | None, dict[str, Any] | None]:
    event: str | None = None
    data_lines: list[str] = []
    for line in frame.splitlines():
        if line.startswith("event:"):
            event = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].strip())
    if event is None or not data_lines:
        return event, None
    try:
        payload = json.loads("\n".join(data_lines))
    except json.JSONDecodeError:
        return event, None
    return event, payload if isinstance(payload, dict) else None


def _cmd_brief(args: Any, ctx: _Context) -> int:
    headers = _headers(args)
    values = [value for group in args.inputs for value in group]
    profile = load_profile_input(args.profile)
    inputs, uploads = _build_inputs(values)
    options: dict[str, Any] = {"language": args.language}
    if "X-LLM-Api-Key" not in headers:
        options["provider"] = "local"
    if args.top_k is not None:
        options["top_k"] = args.top_k
    if args.days is not None:
        options["days"] = args.days
    try:
        request = BriefRequest.model_validate(
            {"profile": profile.model_dump(mode="json"), "inputs": inputs, "options": options}
        )
    except ValidationError:
        raise CliUsageError("invalid brief request") from None
    result_payload: dict[str, Any] | None = None
    error_payload: dict[str, Any] | None = None
    with SQLiteRepository(_repo_path(args)) as repo:
        workbench = _workbench(repo, ctx)
        with closing(workbench.stream_brief(request, headers, uploads)) as stream:
            for frame in stream:
                if frame == ": ping\n\n":
                    continue
                event, payload = _parse_frame(frame)
                if payload is None:
                    continue
                if event == "node_started":
                    print(str(payload.get("node", "")), file=sys.stderr)
                elif event == "warning":
                    code_text = str(payload.get("code", ""))
                    message = str(payload.get("message", ""))
                    suffix = f"{code_text}: {message}" if code_text not in {"", "warning"} else message
                    print(f"warning: {suffix}", file=sys.stderr)
                elif event == "result":
                    result_payload = payload
                elif event == "error" and isinstance(payload.get("error"), dict):
                    error_payload = payload["error"]
    if error_payload is not None:
        print(f"error: {error_payload.get('code', 'internal_error')}: "
              f"{error_payload.get('message', 'Unexpected error.')}", file=sys.stderr)
        return 3
    if result_payload is None:
        print(_INTERNAL, file=sys.stderr)
        return 1
    try:
        result = BriefResult.model_validate(
            {k: v for k, v in result_payload.items() if k not in {"seq", "ts"}}
        )
    except ValidationError:
        print(_INTERNAL, file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result.model_dump(mode="json"), ensure_ascii=False, indent=2))
    else:
        markdown = result.export_markdown
        sys.stdout.write(markdown if markdown.endswith("\n") else markdown + "\n")
    return 0


def _cmd_export(args: Any, ctx: _Context) -> int:
    with SQLiteRepository(_repo_path(args)) as repo:
        run = repo.get_run(args.run_id)
        if run is None:
            raise CliUsageError("run not found")
        result = _workbench(repo, ctx).brief_result(run)
        if args.format == "md":
            markdown = export_markdown(result)
            sys.stdout.write(markdown if markdown.endswith("\n") else markdown + "\n")
        else:
            print(json.dumps(export_json(result), ensure_ascii=False, indent=2))
    return 0


def _cmd_refresh(args: Any, ctx: _Context) -> int:
    with SQLiteRepository(_repo_path(args)) as repo:
        summary = refresh_with_fetcher(
            repo, now=_now(ctx), purge_only=args.purge_only,
            fetcher_factory=ctx.fetcher_factory or build_fetcher,
        )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def _cmd_seed_sources(args: Any) -> int:
    with SQLiteRepository(_repo_path(args)) as repo:
        total = seed_default_sources(repo)
    print(f"Danh mục {total} nguồn dùng chung đã có trong cơ sở dữ liệu SQLite.")
    return 0


def _cmd_annotate(args: Any, ctx: _Context) -> int:
    with SQLiteRepository(_repo_path(args)) as repo:
        if args.list:
            feedback = list_annotations(repo, args.run_id)
            print(json.dumps([item.model_dump(mode="json") for item in feedback],
                             ensure_ascii=False, indent=2))
            return 0
        feedback_id = add_annotation(repo, args.run_id, args.claim, args.label, args.note)
    print(json.dumps({"id": feedback_id}, ensure_ascii=False))
    return 0


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise CliUsageError("invalid arguments")


def _add_common(parser: argparse.ArgumentParser, *, suppress: bool = False) -> None:
    default = argparse.SUPPRESS if suppress else None
    parser.add_argument("--db", default=default, help="SQLite database path")
    parser.add_argument("--llm-base-url", default=default,
                        help="BYOK LLM base URL (requires --llm-key-env)")
    parser.add_argument("--llm-model", default=default, help="BYOK LLM model (requires --llm-key-env)")
    parser.add_argument("--llm-key-env", default=default, metavar="NAME",
                        help="environment variable holding the BYOK API key")


def _build_parser() -> _Parser:
    parser = _Parser(prog="veribrief", description="VeriBrief command-line interface")
    _add_common(parser)
    common = _Parser(add_help=False)
    _add_common(common, suppress=True)
    sub = parser.add_subparsers(dest="command", required=True, parser_class=_Parser)

    brief = sub.add_parser("brief", parents=[common], help="generate a verified brief")
    brief.add_argument("--profile", required=True, help="profile JSON file")
    brief.add_argument("--input", "--inputs", dest="inputs", action="append", nargs="+",
                       required=True, metavar="PATH_OR_URL",
                       help=".txt/.md file path or URL (repeatable)")
    brief.add_argument("--json", action="store_true", help="print BriefResult JSON instead of Markdown")
    brief.add_argument("--language", choices=["en", "vi"], default="en")
    brief.add_argument("--top-k", type=int, default=None)
    brief.add_argument("--days", type=int, default=None)

    export = sub.add_parser("export", parents=[common], help="export a stored run")
    export.add_argument("run_id")
    export.add_argument("--format", required=True, choices=["md", "json"])

    refresh = sub.add_parser("refresh", parents=[common], help="refresh the shared corpus")
    refresh.add_argument("--purge-only", action="store_true")

    sub.add_parser("seed-sources", parents=[common], help="thêm các nguồn dùng chung mặc định vào SQLite")

    evaluate = sub.add_parser("eval", parents=[common], help="đánh giá ngoại tuyến")
    evaluate.add_argument("--corpus", help="tệp JSON chứa bộ tài liệu")
    evaluate.add_argument("--profile", help="tệp JSON chứa hồ sơ quan tâm")
    evaluate.add_argument("--retrieval-vi-en", action="store_true",
                          help="So sánh recall@10 trên bộ truy vấn Việt–Anh có sẵn.")

    ablate = sub.add_parser("ablate", parents=[common], help="baseline vs one component disabled")
    ablate.add_argument("--corpus", required=True, help="corpus JSON file")
    ablate.add_argument("--profile", required=True, help="profile JSON file")
    ablate.add_argument("--toggle", required=True,
                        choices=["deduplicate", "history", "verify", "routing", "multi_agent"])

    experiment = sub.add_parser("experiment", parents=[common], help="run RunOptions variants")
    experiment.add_argument("--config", required=True, help="experiment config JSON file")
    experiment.add_argument("--corpus", default=None, help="corpus JSON file (or config corpus)")
    experiment.add_argument("--profile", default=None, help="profile JSON file (or config profile)")

    annotate = sub.add_parser("annotate", parents=[common], help="add or list run annotations")
    annotate.add_argument("run_id")
    annotate.add_argument("--claim", default=None)
    annotate.add_argument("--label", choices=["correct", "incorrect", "unsure"], default=None)
    annotate.add_argument("--note", default=None)
    annotate.add_argument("--list", action="store_true")
    return parser


def main(
    argv: list[str] | None = None,
    *,
    provider_transport: Any = None,
    fetcher_factory: Callable[[], Any] | None = None,
    transport: Any = None,
    clock: Callable[[], datetime] | None = None,
) -> int:
    """CLI entry point. ``transport`` aliases ``provider_transport`` (and builds
    a ``SafeFetcher`` when no fetcher factory is supplied); tests inject
    ``httpx.MockTransport`` objects through these hooks."""
    parser = _build_parser()
    try:
        args = parser.parse_args(argv)
    except CliUsageError:
        parser.print_usage(sys.stderr)
        print("error: invalid arguments", file=sys.stderr)
        return 2
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else 0
    effective_provider = provider_transport if provider_transport is not None else transport
    effective_factory = fetcher_factory
    if effective_factory is None and transport is not None:
        effective_factory = partial(build_fetcher, transport=transport)
    ctx = _Context(effective_provider, effective_factory, clock)
    try:
        if args.command == "brief":
            return _cmd_brief(args, ctx)
        if args.command == "export":
            return _cmd_export(args, ctx)
        if args.command == "refresh":
            return _cmd_refresh(args, ctx)
        if args.command == "seed-sources":
            return _cmd_seed_sources(args)
        if args.command == "annotate":
            return _cmd_annotate(args, ctx)
        if args.command == "eval":
            return cmd_eval(args, ctx.provider_transport, ctx.clock or utcnow)
        if args.command == "ablate":
            return cmd_ablate(args, ctx.provider_transport, ctx.clock or utcnow)
        if args.command == "experiment":
            return cmd_experiment(args, ctx.provider_transport, ctx.clock or utcnow)
        print(_INTERNAL, file=sys.stderr)
        return 1
    except CliUsageError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except WorkbenchError as exc:
        print(f"error: {exc.code}: {exc.message}", file=sys.stderr)
        return 3
    except BrokenPipeError:
        return 1
    except Exception:
        print(_INTERNAL, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
