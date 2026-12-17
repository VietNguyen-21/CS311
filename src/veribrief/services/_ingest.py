"""Workbench ingestion, including the provider-backed extraction step."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from threading import Event

from pydantic import AwareDatetime, Field
from pydantic_core import PydanticSerializationError

from veribrief.core.models import Article, DigestRun, Record, Source
from veribrief.core.text import normalize, sentences
from veribrief.ingestion.fetcher import FetchError, SafeFetcher
from veribrief.ingestion.inputs import (
    IngestionError,
    article_from_fetch,
    from_paste_text,
    from_pasted_articles,
    from_upload,
)
from veribrief.ingestion.sources import fetch_source
from veribrief.rag.providers import ProviderSession
from veribrief.storage.base import Repository

from .dto import BriefRequest, PasteInput, UploadInput, WebInput
from .errors import WorkbenchError
from .seed_sources import DEFAULT_SOURCES

_SEEDED_SOURCE_KEYS = {(source.kind, source.locator) for source in DEFAULT_SOURCES}

WARNING_MESSAGES = {
    "content_too_short": "Skipped article text shorter than 30 characters.",
    "future_dated": "Skipped an article dated after the run time.",
    "fetch_blocked": "The URL is blocked by the fetch policy.",
    "robots_disallowed": "The site does not permit fetching this resource.",
    "fetch_failed": "The resource could not be fetched.",
    "feed_rejected": "The source feed could not be parsed.",
    "corpus_miss": "Kho dùng chung chưa có bài phù hợp cho nguồn này. Đang lấy bài trực tiếp từ nguồn.",
    "llm_crawl_unverifiable": "The model extraction contained too little verifiable source text.",
    "translation_requires_byok": "Vietnamese translation needs an LLM API key. English text was retained.",
}


@dataclass(frozen=True)
class UploadPart:
    file_field: str
    filename: str
    content_type: str
    data: bytes


@dataclass
class BriefCorpus:
    articles: list[Article]
    presets: dict[tuple[str, str], list[Article]]


def read_brief_corpus(
    repository: Repository, run: DigestRun, web_inputs: Sequence[WebInput], *, shared_presets: bool,
) -> BriefCorpus:
    now = min(run.created_at, run.options.as_of or run.created_at)
    articles = [article for article in repository.articles(run.options.dataset) if article.published_at <= now]
    if run.options.dataset != "live":
        return BriefCorpus(articles, {})
    if not shared_presets:
        return BriefCorpus([], {})
    requested = {
        (entry.kind, entry.locator) for item in web_inputs for entry in item.sources or ()
    } & _SEEDED_SOURCE_KEYS
    if not requested:
        return BriefCorpus([], {})

    # Postgres assigns UUIDs at seed time, so resolve catalog keys against the shared rows.
    by_id = {source.id: (source.kind, source.locator) for source in repository.list_sources()
             if source.shared and source.enabled and (source.kind, source.locator) in requested}
    batches: dict[tuple[str, str], list[Article]] = defaultdict(list)
    for article in articles:
        key = by_id.get(article.source_id) if article.source_id is not None else None
        if key is not None and article.origin_type == "web" and not article.is_demo:
            batches[key].append(article)
    presets = {key: sorted(batches[key], key=lambda article: article.published_at, reverse=True)[:10]
               for key in requested}
    return BriefCorpus([], presets)


def prepare_local_inputs(
    request: BriefRequest, uploads: Sequence[UploadPart], now: datetime
) -> tuple[list[Article], list[str]]:
    """Validate multipart metadata and normalize the local inputs before streaming."""
    if len(uploads) > 10:
        raise WorkbenchError("payload_too_large")
    try:
        request_size = len(request.model_dump_json(exclude_unset=True).encode("utf-8"))
    except (UnicodeError, PydanticSerializationError):
        raise WorkbenchError("invalid_encoding") from None
    if request_size + sum(len(part.data) for part in uploads) > 4_000_000:
        raise WorkbenchError("payload_too_large")
    parts = {part.file_field: part for part in uploads}
    referenced = {item.file_field for item in request.inputs if isinstance(item, UploadInput)}
    if len(parts) != len(uploads) or parts.keys() != referenced:
        raise WorkbenchError("invalid_request")

    articles: list[Article] = []
    warnings: list[str] = []
    try:
        for item in request.inputs:
            if isinstance(item, PasteInput):
                if item.text is not None:
                    batch, notes = from_paste_text(item.text, now=now)
                else:
                    batch, notes = from_pasted_articles(
                        [article.model_dump() for article in item.articles or ()], now=now
                    )
            elif isinstance(item, UploadInput):
                part = parts[item.file_field]
                media_type = part.content_type.split(";", 1)[0].strip().lower()
                if media_type not in {"text/plain", "text/markdown"}:
                    raise WorkbenchError("unsupported_media_type")
                batch, notes = from_upload(part.filename, part.data, now=now)
            else:
                continue
            articles.extend(batch)
            warnings.extend(note["code"] for note in notes)
    except IngestionError as error:
        raise WorkbenchError(error.code) from None
    return articles, warnings


class _CrawlOutput(Record):
    title: str = Field(min_length=1, max_length=300)
    content: str = Field(max_length=200_000)
    published_at: AwareDatetime | None = None


def ingest_source(
    fetcher: SafeFetcher, source: Source, now: datetime, *, deadline: float, cancel: Event,
    respect_robots: bool,
) -> tuple[list[Article], list[str]]:
    fetched = fetch_source(
        fetcher, source, now=now, newest_limit=10, deadline=deadline, cancel=cancel,
        respect_robots=respect_robots,
    )
    return fetched.articles, [note["code"] for note in fetched.warnings]


def ingest_url(
    fetcher: SafeFetcher, url: str, crawl: str, session: ProviderSession, now: datetime,
    *, deadline: float, cancel: Event, respect_robots: bool,
) -> tuple[list[Article], list[str]]:
    try:
        result = fetcher.fetch(url, deadline=deadline, cancel=cancel, respect_robots=respect_robots)
        page = article_from_fetch(result, now=now)
    except (FetchError, IngestionError) as error:
        code = "llm_crawl_unverifiable" if crawl == "llm" and error.code == "content_too_short" else error.code
        return [], [code]
    if crawl == "fetch":
        return [page], []
    extracted = session.structured(
        "llm_crawl",
        "Extract the article's title, text and optional publication time. Copy complete sentences "
        "verbatim from the source. Omit the publication time if absent.",
        {"title": page.title, "source": page.content[:32_000]},
        _CrawlOutput,
    )
    selected = set(sentences(extracted.content))
    content = "\n".join(sentence for sentence in sentences(page.content) if sentence in selected)
    if len(normalize(content)) < 30:
        return [], ["llm_crawl_unverifiable"]
    published_at = extracted.published_at or page.published_at
    if published_at > now:
        return [], ["future_dated"]
    return [
        page.model_copy(
            update={
                "title": normalize(extracted.title) or page.title,
                "content": content,
                "published_at": published_at,
            }
        )
    ], []
