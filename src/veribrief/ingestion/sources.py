"""RSS/Atom, GitHub, arXiv, and web source crawlers over ``SafeFetcher``."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

from veribrief.core.models import Article, ContentKind, Source, stable_id
from veribrief.core.text import canonical_url, normalize

from .extract import extract_html, normalize_lines
from .fetcher import FetchError, FetchResult, SafeFetcher
from .inputs import IngestionError, IngestionWarning, article_from_fetch

_INVALID_LOCATOR = "Invalid source locator."
_MAX_ARTICLES = 50
_GITHUB_RE = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
_ARXIV_RE = re.compile(r"[a-z-]+(\.[A-Za-z-]+)?")
_FEED_ACCEPT = "application/rss+xml, application/atom+xml, application/xml, text/xml"
_XML_LANG = "{http://www.w3.org/XML/1998/namespace}lang"


def source_url(source: Source) -> str:
    """Map a typed source locator to its HTTPS fetch URL (pure, no network)."""
    locator = source.locator
    if source.kind in {"rss", "web"}:
        try:
            return canonical_url(locator)
        except ValueError:
            raise ValueError(_INVALID_LOCATOR) from None
    if source.kind == "github":
        if _GITHUB_RE.fullmatch(locator) is None or any(
            part in {".", ".."} for part in locator.split("/")
        ):
            raise ValueError(_INVALID_LOCATOR)
        owner, repo = locator.split("/", 1)
        return f"https://api.github.com/repos/{owner}/{repo}/releases?per_page=10"
    if source.kind == "arxiv":
        if _ARXIV_RE.fullmatch(locator) is None:
            raise ValueError(_INVALID_LOCATOR)
        return (
            "https://export.arxiv.org/api/query"
            f"?search_query=cat:{locator}&sortBy=submittedDate&sortOrder=descending&max_results=20"
        )
    raise ValueError(_INVALID_LOCATOR)


@dataclass(frozen=True)
class SourceFetch:
    articles: list[Article]
    warnings: list[IngestionWarning]
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False


@dataclass(frozen=True)
class _Item:
    title: str
    url: str
    text: str
    published_at: datetime | None
    index: int


class _FeedRejected(Exception):
    pass


def fetch_source(
    fetcher: SafeFetcher,
    source: Source,
    *,
    now: datetime,
    etag: str | None = None,
    last_modified: str | None = None,
) -> SourceFetch:
    """Fetch one source through ``fetcher``; storage stays with the caller.

    ``etag``/``last_modified`` are passed through for conditional requests and
    kept unchanged when the fetch fails, so the caller can retain its crawl
    entry. Network failures become a single warning rather than an exception.
    """
    url = source_url(source)
    try:
        if source.kind == "web":
            return _fetch_web(fetcher, source, url, now=now, etag=etag, last_modified=last_modified)
        if source.kind == "github":
            return _fetch_github(fetcher, source, url, now=now, etag=etag, last_modified=last_modified)
        return _fetch_feed(fetcher, source, url, now=now, etag=etag, last_modified=last_modified)
    except FetchError as error:
        return SourceFetch([], [{"code": error.code, "index": 0}], etag, last_modified, False)


def _result_validators(
    result: FetchResult, etag: str | None, last_modified: str | None
) -> tuple[str | None, str | None]:
    if result.not_modified:
        return result.etag or etag, result.last_modified or last_modified
    return result.etag, result.last_modified


def _rejected(etag: str | None, last_modified: str | None) -> SourceFetch:
    return SourceFetch([], [{"code": "feed_rejected", "index": 0}], etag, last_modified, False)


def _fetch_feed(
    fetcher: SafeFetcher,
    source: Source,
    url: str,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
) -> SourceFetch:
    result = fetcher.fetch(url, etag=etag, last_modified=last_modified, accept=_FEED_ACCEPT)
    new_etag, new_lm = _result_validators(result, etag, last_modified)
    if result.not_modified:
        return SourceFetch([], [], new_etag, new_lm, True)
    try:
        items, language = _parse_feed(result.content, arxiv=source.kind == "arxiv")
    except _FeedRejected:
        return _rejected(new_etag, new_lm)
    articles, warnings = _collect(
        source,
        items,
        now=now,
        content_kind="abstract" if source.kind == "arxiv" else "feed_summary",
        language="en" if source.kind == "arxiv" else language,
    )
    return SourceFetch(articles, warnings, new_etag, new_lm, False)


def _fetch_github(
    fetcher: SafeFetcher,
    source: Source,
    url: str,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
) -> SourceFetch:
    result = fetcher.fetch(url, etag=etag, last_modified=last_modified, accept="application/json")
    new_etag, new_lm = _result_validators(result, etag, last_modified)
    if result.not_modified:
        return SourceFetch([], [], new_etag, new_lm, True)
    try:
        data = json.loads(result.content)
    except ValueError:
        return _rejected(new_etag, new_lm)
    if not isinstance(data, list):
        return _rejected(new_etag, new_lm)
    if not data:
        return _fetch_readme(fetcher, source, now=now, etag=new_etag, last_modified=new_lm)
    items: list[_Item] = []
    for index, release in enumerate(data):
        if not isinstance(release, dict) or release.get("draft") or release.get("prerelease"):
            continue
        items.append(
            _Item(
                title=normalize(_as_str(release.get("name")) or _as_str(release.get("tag_name"))),
                url=_as_str(release.get("html_url")),
                text=normalize_lines(_as_str(release.get("body"))),
                published_at=_parse_iso(_as_str(release.get("published_at"))),
                index=index,
            )
        )
    articles, warnings = _collect(source, items, now=now, content_kind="release_notes", language=None)
    return SourceFetch(articles, warnings, new_etag, new_lm, False)


def _fetch_readme(
    fetcher: SafeFetcher,
    source: Source,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
) -> SourceFetch:
    owner, repo = source.locator.split("/", 1)
    try:
        result = fetcher.fetch(
            f"https://api.github.com/repos/{owner}/{repo}/readme",
            accept="application/vnd.github.raw",
        )
    except FetchError as error:
        return SourceFetch([], [{"code": error.code, "index": 0}], etag, last_modified, False)
    if result.not_modified:
        return SourceFetch([], [], etag, last_modified, True)
    item = _Item(
        title=repo,
        url=f"https://github.com/{owner}/{repo}",
        text=normalize_lines(result.content.decode("utf-8-sig", errors="replace")),
        published_at=now,
        index=0,
    )
    articles, warnings = _collect(source, [item], now=now, content_kind="full_text", language=None)
    return SourceFetch(articles, warnings, etag, last_modified, False)


def _fetch_web(
    fetcher: SafeFetcher,
    source: Source,
    url: str,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
) -> SourceFetch:
    result = fetcher.fetch(url, etag=etag, last_modified=last_modified)
    new_etag, new_lm = _result_validators(result, etag, last_modified)
    if result.not_modified:
        return SourceFetch([], [], new_etag, new_lm, True)
    try:
        article = article_from_fetch(result, now=now)
    except IngestionError as error:
        return SourceFetch([], [{"code": error.code, "index": 0}], new_etag, new_lm, False)
    hostname = _hostname(article.url)
    article = article.model_copy(
        update={"source_id": source.id, "source": _source_name(source, hostname)}
    )
    return SourceFetch([article], [], new_etag, new_lm, False)


def _collect(
    source: Source,
    items: list[_Item],
    *,
    now: datetime,
    content_kind: ContentKind,
    language: str | None,
) -> tuple[list[Article], list[IngestionWarning]]:
    articles: list[Article] = []
    warnings: list[IngestionWarning] = []
    seen: set[str] = set()
    for item in items:
        if len(articles) >= _MAX_ARTICLES:
            break
        if item.published_at is None:
            continue
        try:
            url = canonical_url(item.url)
        except ValueError:
            continue
        if len(normalize(item.text)) < 30:
            warnings.append({"code": "content_too_short", "index": item.index})
            continue
        if item.published_at > now:
            warnings.append({"code": "future_dated", "index": item.index})
            continue
        article = Article(
            id=stable_id(url, "a_"),
            url=url,
            title=item.title or _hostname(url),
            source=_source_name(source, _hostname(url)),
            published_at=item.published_at,
            fetched_at=now,
            content=item.text,
            content_kind=content_kind,
            origin_type="web",
            source_id=source.id,
            language=language,
        )
        if article.id not in seen:
            seen.add(article.id)
            articles.append(article)
    return articles, warnings


def _source_name(source: Source, hostname: str) -> str:
    return (source.name or "").strip() or hostname


def _hostname(url: str) -> str:
    return urlsplit(url).hostname or ""


def _as_str(value: object) -> str:
    return value if isinstance(value, str) else ""


def _parse_feed(content: bytes, *, arxiv: bool) -> tuple[list[_Item], str | None]:
    lowered = content.lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        raise _FeedRejected
    try:
        root = ET.fromstring(content)
    except (ET.ParseError, ValueError):
        raise _FeedRejected from None
    kind = _local(root.tag)
    if kind == "rss":
        return _parse_rss(root)
    if kind == "feed":
        return _parse_atom(root, arxiv=arxiv)
    raise _FeedRejected


def _parse_rss(root: ET.Element) -> tuple[list[_Item], str | None]:
    channel = _child(root, "channel")
    if channel is None:
        raise _FeedRejected
    language = _language_tag(_raw_text(_child(channel, "language")))
    items: list[_Item] = []
    for index, element in enumerate(c for c in channel if _local(c.tag) == "item"):
        body = _child(element, "description")
        if not _raw_text(body).strip():
            body = _child(element, "encoded")
        items.append(
            _Item(
                title=normalize(_raw_text(_child(element, "title"))),
                url=_raw_text(_child(element, "link")).strip(),
                text=_plain_text(_raw_text(body)),
                published_at=_parse_rfc2822(_raw_text(_child(element, "pubdate"))),
                index=index,
            )
        )
    return items, language


def _parse_atom(root: ET.Element, *, arxiv: bool) -> tuple[list[_Item], str | None]:
    language = _language_tag(
        root.get(_XML_LANG) or root.get("xml:lang") or _raw_text(_child(root, "language"))
    )
    date_names = ("published", "updated") if arxiv else ("updated", "published")
    items: list[_Item] = []
    for index, entry in enumerate(c for c in root if _local(c.tag) == "entry"):
        body = _child(entry, "summary")
        if not _raw_text(body).strip():
            body = _child(entry, "content")
        published_at = None
        for name in date_names:
            published_at = _parse_iso(_raw_text(_child(entry, name)))
            if published_at is not None:
                break
        items.append(
            _Item(
                title=normalize(_raw_text(_child(entry, "title"))),
                url=_atom_link(entry),
                text=_plain_text(_raw_text(body)),
                published_at=published_at,
                index=index,
            )
        )
    return items, language


def _local(tag: object) -> str:
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _child(element: ET.Element | None, name: str) -> ET.Element | None:
    if element is None:
        return None
    return next((child for child in element if _local(child.tag) == name), None)


def _raw_text(element: ET.Element | None) -> str:
    if element is None:
        return ""
    if len(element):
        return " ".join(text for text in element.itertext())
    return element.text or ""


def _plain_text(raw: str) -> str:
    if "<" in raw:
        return extract_html(raw).text
    return normalize_lines(raw)


def _atom_link(entry: ET.Element) -> str:
    candidates: list[tuple[str, str]] = []
    for link in entry:
        if _local(link.tag) != "link":
            continue
        href = (link.get("href") or "").strip()
        if href:
            candidates.append(((link.get("rel") or "").strip().lower(), href))
    for rel, href in candidates:
        if rel in {"", "alternate"}:
            return href
    return candidates[0][1] if candidates else ""


def _language_tag(value: str | None) -> str | None:
    if not value:
        return None
    primary = value.strip().replace("_", "-").split("-", 1)[0].lower()
    return primary if primary.isalpha() else None


def _parse_iso(value: str) -> datetime | None:
    text = value.strip()
    if not text:
        return None
    if text[-1] in {"Z", "z"}:
        text = f"{text[:-1]}+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.utcoffset() is None:
        return None
    return parsed.astimezone(UTC)


def _parse_rfc2822(value: str) -> datetime | None:
    text = value.strip()
    if not text:
        return None
    try:
        parsed = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if parsed.utcoffset() is None:
        return None
    return parsed.astimezone(UTC)
