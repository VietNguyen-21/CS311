"""Normalize pasted, uploaded, and fetched source material into articles."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import PurePath
from typing import Literal, NotRequired, TypedDict
from urllib.parse import urlsplit

from veribrief.core.models import Article, stable_id
from veribrief.core.text import normalize, sentences

from .extract import extract_document, normalize_lines
from .fetcher import FetchError, FetchResult, SafeFetcher

_MAX_PASTE_CHARS = 200_000
_MAX_UPLOAD_BYTES = 1_000_000
_Origin = Literal["paste", "upload"]
_IngestionCode = Literal[
    "payload_too_large",
    "unsupported_media_type",
    "invalid_encoding",
    "invalid_request",
    "content_too_short",
    "future_dated",
]


class IngestionError(Exception):
    def __init__(self, code: _IngestionCode) -> None:
        self.code = code
        super().__init__(code)


class PastedArticle(TypedDict):
    content: str
    title: NotRequired[str | None]
    published_at: NotRequired[datetime | None]


class IngestionWarning(TypedDict):
    code: str
    index: int


_Normalized = tuple[list[Article], list[IngestionWarning]]


def from_paste_text(text: str, *, now: datetime) -> _Normalized:
    return from_pasted_articles([{"content": text}], now=now)


def from_pasted_articles(items: Sequence[PastedArticle], *, now: datetime) -> _Normalized:
    if len(items) > 50:
        raise IngestionError("payload_too_large")
    articles: dict[str, Article] = {}
    warnings: list[IngestionWarning] = []
    for index, item in enumerate(items):
        content = item["content"]
        if len(content) > _MAX_PASTE_CHARS:
            raise IngestionError("payload_too_large")
        title = item.get("title")
        if title is not None and not 1 <= len(title) <= 300:
            raise IngestionError("invalid_request")
        try:
            article = _local_article(
                content, "paste", now=now, title=title, published_at=item.get("published_at")
            )
        except IngestionError as error:
            warnings.append({"code": _warning_code(error), "index": index})
        else:
            articles.setdefault(article.id, article)
    return list(articles.values()), warnings


def from_upload(filename: str, data: bytes, *, now: datetime) -> _Normalized:
    if (
        any(char in filename for char in "/\\:")
        or not filename.isprintable()
        or PurePath(filename).suffix.lower() not in {".txt", ".md"}
    ):
        raise IngestionError("unsupported_media_type")
    if len(data) > _MAX_UPLOAD_BYTES:
        raise IngestionError("payload_too_large")
    try:
        content = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise IngestionError("invalid_encoding") from None
    try:
        article = _local_article(content, "upload", now=now, title=filename, filename=filename)
    except IngestionError as error:
        return [], [{"code": _warning_code(error), "index": 0}]
    return [article], []


def _local_article(
    content: str,
    origin: _Origin,
    *,
    now: datetime,
    title: str | None = None,
    filename: str | None = None,
    published_at: datetime | None = None,
) -> Article:
    content = normalize_lines(content)
    normalized = normalize(content)
    try:
        article_id = stable_id(f"{origin}\n{normalized}", "a_")
        if title is not None:
            title.encode("utf-8")
    except UnicodeEncodeError:
        raise IngestionError("invalid_encoding") from None
    published_at = _check_article(normalized, published_at, now)
    return Article(
        id=article_id,
        url=f"veribrief://{origin}/{article_id}",
        title=title if title and title.strip() else sentences(content)[0][:120],
        source=filename or "Pasted text",
        published_at=published_at,
        fetched_at=now,
        content=content,
        origin_type=origin,
    )


def from_web(fetcher: SafeFetcher, urls: Sequence[str], *, now: datetime) -> _Normalized:
    if len(urls) > 10:
        raise IngestionError("payload_too_large")
    if any(len(url) > 2048 for url in urls):
        raise IngestionError("invalid_request")
    articles: dict[str, Article] = {}
    warnings: list[IngestionWarning] = []
    for index, url in enumerate(urls):
        try:
            article = article_from_fetch(fetcher.fetch(url), now=now)
        except FetchError as error:
            warnings.append({"code": error.code, "index": index})
        except IngestionError as error:
            warnings.append({"code": _warning_code(error), "index": index})
        else:
            articles.setdefault(article.id, article)
    return list(articles.values()), warnings


def article_from_fetch(result: FetchResult, *, now: datetime) -> Article:
    """Normalize a fetched web result, including when the caller handles validators."""
    url = result.url
    hostname = urlsplit(url).hostname or ""
    extracted = extract_document(result.content, result.content_type)
    published_at = _check_article(normalize(extracted.text), extracted.published_at, now)
    return Article(
        id=stable_id(url, "a_"),
        url=url,
        title=extracted.title or hostname,
        source=hostname,
        published_at=published_at,
        fetched_at=now,
        content=extracted.text,
        language=extracted.language,
        content_kind="full_text",
        origin_type="web",
    )


def _check_article(normalized: str, published_at: datetime | None, now: datetime) -> datetime:
    if len(normalized) < 30:
        raise IngestionError("content_too_short")
    if published_at is None:
        return now
    try:
        if published_at.utcoffset() is None:
            raise IngestionError("invalid_request")
        published_at = published_at.astimezone(UTC)
    except (ValueError, OverflowError):
        raise IngestionError("invalid_request") from None
    if published_at > now:
        raise IngestionError("future_dated")
    return published_at


def _warning_code(error: IngestionError) -> str:
    if error.code in {"content_too_short", "future_dated"}:
        return error.code
    raise error
