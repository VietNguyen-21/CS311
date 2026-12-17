"""Workbench ingestion, including the provider-backed extraction step."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from threading import Event

from pydantic import AwareDatetime, Field
from pydantic_core import PydanticSerializationError

from veribrief.core.models import Article, Record, Source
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

from .dto import BriefRequest, PasteInput, UploadInput
from .errors import WorkbenchError

WARNING_MESSAGES = {
    "content_too_short": "Skipped article text shorter than 30 characters.",
    "future_dated": "Skipped an article dated after the run time.",
    "fetch_blocked": "The URL is blocked by the fetch policy.",
    "robots_disallowed": "The site does not permit fetching this resource.",
    "fetch_failed": "The resource could not be fetched.",
    "feed_rejected": "The source feed could not be parsed.",
    "llm_crawl_unverifiable": "The model extraction contained too little verifiable source text.",
    "translation_requires_byok": "Vietnamese translation needs an LLM API key. English text was retained.",
}


@dataclass(frozen=True)
class UploadPart:
    file_field: str
    filename: str
    content_type: str
    data: bytes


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
) -> tuple[list[Article], list[str]]:
    fetched = fetch_source(fetcher, source, now=now, newest_limit=10, deadline=deadline, cancel=cancel)
    return fetched.articles, [note["code"] for note in fetched.warnings]


def ingest_url(
    fetcher: SafeFetcher, url: str, crawl: str, session: ProviderSession, now: datetime,
    *, deadline: float, cancel: Event,
) -> tuple[list[Article], list[str]]:
    try:
        page = article_from_fetch(fetcher.fetch(url, deadline=deadline, cancel=cancel), now=now)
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
