"""RSS/Atom, GitHub, arXiv, and web source crawlers over ``SafeFetcher``."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from functools import partial
from threading import Event
from urllib.parse import urlsplit

from veribrief.core.models import Article, ContentKind, Source, stable_id
from veribrief.core.text import canonical_url, is_safe_article_url, normalize

from .extract import extract_document, extract_html, extract_xhtml, normalize_lines
from .fetcher import FetchError, FetchResult, SafeFetcher
from .inputs import IngestionError, IngestionWarning, article_from_fetch

_INVALID_LOCATOR = "Invalid source locator."
_MAX_ARTICLES = 50
# Bound page requests so one sparse feed leaves refresh time for other sources.
_MAX_RSS_PAGE_ATTEMPTS = 10
_GITHUB_RE = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
_ARXIV_RE = re.compile(r"[a-z-]+(\.[A-Za-z-]+)?")
_ARXIV_ABS_PATH = re.compile(r"/abs/(?:[0-9]{4}\.[0-9]{4,5}|[A-Za-z][A-Za-z0-9.-]*/[0-9]{7})(?:v[0-9]+)?")
_ARXIV_FEED_PREFIX = re.compile(r"\AarXiv:\S+\s+Announce Type:\s*\S+\s*Abstract:\s*")
_FEED_ACCEPT = "application/rss+xml, application/atom+xml, application/xml, text/xml"
_XML_LANG = "{http://www.w3.org/XML/1998/namespace}lang"
_UNSAFE_XML = re.compile(r"<\s*!\s*(?:doctype|entity)\b", re.IGNORECASE)
_XML_DECLARATION = re.compile(r"\A\s*<\?xml(?=\s)([^?]*)\?>", re.IGNORECASE)
_DECLARED_ENCODING = re.compile(r"\bencoding\s*=\s*(['\"])([^'\"]*)\1", re.IGNORECASE)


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
        return f"https://rss.arxiv.org/rss/{locator}"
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
    newest_limit: int | None = None,
    deadline: float | None = None,
    cancel: Event | None = None,
    respect_robots: bool | None = None,
) -> SourceFetch:
    """Fetch one source through ``fetcher``; storage stays with the caller.

    ``etag``/``last_modified`` are passed through for conditional requests and
    retained if the primary fetch fails. The README fallback clears them so it
    can be fetched again on the next refresh. Network failures become warnings.
    For inline briefs, ``newest_limit`` selects the latest items regardless of feed order.
    """
    url = source_url(source)
    fetch = fetcher.fetch
    if deadline is not None or cancel is not None:
        fetch = partial(fetch, deadline=deadline, cancel=cancel)
    try:
        if source.kind == "web":
            return _fetch_web(
                partial(fetch, respect_robots=respect_robots),
                source, url, now=now, etag=etag, last_modified=last_modified,
            )
        fetch_data = partial(fetch, respect_robots=False)
        if source.kind == "github":
            return _fetch_github(
                fetch_data, source, url, now=now, etag=etag, last_modified=last_modified, newest_limit=newest_limit,
            )
        return _fetch_feed(
            fetch_data, source, url, now=now, etag=etag, last_modified=last_modified, newest_limit=newest_limit,
            fetch_page=partial(fetch, respect_robots=True) if source.kind == "rss" else None,
        )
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
    fetch: Callable[..., FetchResult],
    source: Source,
    url: str,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
    newest_limit: int | None,
    fetch_page: Callable[[str], FetchResult] | None,
) -> SourceFetch:
    result = fetch(url, etag=etag, last_modified=last_modified, accept=_FEED_ACCEPT)
    new_etag, new_lm = _result_validators(result, etag, last_modified)
    if result.not_modified:
        return SourceFetch([], [], new_etag, new_lm, True)
    try:
        items, language = _parse_feed(result.content, arxiv=source.kind == "arxiv")
    except _FeedRejected:
        return _rejected(new_etag, new_lm)
    if source.kind == "arxiv":
        items = [
            replace(item, text=_ARXIV_FEED_PREFIX.sub("", item.text, count=1)) for item in items
        ]
    articles, warnings = _collect(
        source,
        items,
        now=now,
        content_kind="abstract" if source.kind == "arxiv" else "feed_summary",
        language="en" if source.kind == "arxiv" else language,
        newest_limit=newest_limit,
        fetch_page=fetch_page,
    )
    return SourceFetch(articles, warnings, new_etag, new_lm, False)


def _fetch_github(
    fetch: Callable[..., FetchResult],
    source: Source,
    url: str,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
    newest_limit: int | None,
) -> SourceFetch:
    result = fetch(url, etag=etag, last_modified=last_modified, accept="application/json")
    new_etag, new_lm = _result_validators(result, etag, last_modified)
    if result.not_modified:
        return SourceFetch([], [], new_etag, new_lm, True)
    try:
        data = json.loads(result.content)
    except (ValueError, RecursionError):
        return _rejected(new_etag, new_lm)
    if not isinstance(data, list):
        return _rejected(new_etag, new_lm)
    if not data:
        return _fetch_readme(fetch, source, now=now)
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
    articles, warnings = _collect(
        source, items, now=now, content_kind="release_notes", language=None, newest_limit=newest_limit,
    )
    return SourceFetch(articles, warnings, new_etag, new_lm, False)


def _fetch_readme(
    fetch: Callable[..., FetchResult],
    source: Source,
    *,
    now: datetime,
) -> SourceFetch:
    owner, repo = source.locator.split("/", 1)
    try:
        result = fetch(
            f"https://api.github.com/repos/{owner}/{repo}/readme",
            accept="application/vnd.github.raw",
        )
    except FetchError as error:
        return SourceFetch([], [{"code": error.code, "index": 0}])
    if result.not_modified:
        return SourceFetch([], [], not_modified=True)
    item = _Item(
        title=repo,
        url=f"https://github.com/{owner}/{repo}",
        text=normalize_lines(result.content.decode("utf-8-sig", errors="replace")),
        published_at=now,
        index=0,
    )
    articles, warnings = _collect(source, [item], now=now, content_kind="full_text", language=None)
    return SourceFetch(articles, warnings)


def _fetch_web(
    fetch: Callable[..., FetchResult],
    source: Source,
    url: str,
    *,
    now: datetime,
    etag: str | None,
    last_modified: str | None,
) -> SourceFetch:
    result = fetch(url, etag=etag, last_modified=last_modified)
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
    newest_limit: int | None = None,
    fetch_page: Callable[[str], FetchResult] | None = None,
) -> tuple[list[Article], list[IngestionWarning]]:
    articles: list[Article] = []
    warnings: list[IngestionWarning] = []
    seen: set[str] = set()
    limit = _MAX_ARTICLES if newest_limit is None else newest_limit
    page_limit = min(limit, _MAX_RSS_PAGE_ATTEMPTS)
    page_attempts = 0
    if newest_limit is not None:
        earliest = datetime.min.replace(tzinfo=UTC)
        items = sorted(items, key=lambda item: item.published_at or earliest, reverse=True)
    for item in items:
        if len(articles) >= limit:
            break
        if item.published_at is None:
            continue
        try:
            url = canonical_url(item.url)
            parts = urlsplit(url)
            if parts.username is not None or parts.port == 0 or not is_safe_article_url(url):
                continue
        except ValueError:
            continue
        article_id = stable_id(url, "a_")
        content = item.text
        kind = content_kind
        if (
            len(normalize(content)) < 30 and fetch_page is not None
            and page_attempts < page_limit and item.published_at <= now and article_id not in seen
        ):
            page_attempts += 1
            try:
                page = fetch_page(url)
                content = extract_document(page.content, page.content_type).text
            except (FetchError, ValueError):
                # The item still has only its short feed text. Use the same skip
                # and source warning as for any other item with insufficient text.
                pass
            else:
                kind = "full_text"
        if len(normalize(content)) < 30:
            warnings.append({"code": "content_too_short", "index": item.index})
            continue
        if item.published_at > now:
            warnings.append({"code": "future_dated", "index": item.index})
            continue
        if article_id in seen:
            continue
        hostname = parts.hostname or ""
        article = Article(
            id=article_id,
            url=url,
            title=item.title or hostname,
            source=_source_name(source, hostname),
            published_at=item.published_at,
            fetched_at=now,
            content=content,
            content_kind=kind,
            origin_type="web",
            source_id=source.id,
            language=language,
        )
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
    try:
        text = content.decode("utf-8-sig")
        if "\x00" in text or _UNSAFE_XML.search(text):
            raise _FeedRejected
        declaration = _XML_DECLARATION.match(text)
        if declaration:
            encoding = _DECLARED_ENCODING.search(declaration[1])
            if encoding and encoding[2].lower() != "utf-8":
                raise _FeedRejected
        root = ET.fromstring(text)
    except (ET.ParseError, ValueError, LookupError):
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
        body = _feed_text(_child(element, "description")) or _feed_text(_child(element, "encoded"))
        items.append(
            _Item(
                title=normalize(_feed_text(_child(element, "title"), plain_by_default=True)),
                url=_raw_text(_child(element, "link")).strip(),
                text=body,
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
        body = _feed_text(_child(entry, "summary")) or _feed_text(_child(entry, "content"))
        published_at = None
        for name in date_names:
            published_at = _parse_iso(_raw_text(_child(entry, name)))
            if published_at is not None:
                break
        items.append(
            _Item(
                title=normalize(_feed_text(_child(entry, "title"), plain_by_default=True)),
                url=_atom_link(entry, arxiv=arxiv),
                text=body,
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


def _feed_text(element: ET.Element | None, *, plain_by_default: bool = False) -> str:
    if element is None:
        return ""
    if len(element):
        return extract_xhtml(element)
    raw = element.text or ""
    kind = (element.get("type") or "").strip().lower()
    if kind in {"html", "text/html"} or (not kind and not plain_by_default and "<" in raw):
        return extract_html(raw).text
    return normalize_lines(raw)


def _atom_link(entry: ET.Element, *, arxiv: bool) -> str:
    candidates: list[tuple[str, str]] = []
    for link in entry:
        if _local(link.tag) != "link":
            continue
        href = (link.get("href") or "").strip()
        if href:
            candidates.append(((link.get("rel") or "").strip().lower(), href))
    if arxiv:
        for _, href in candidates:
            if url := _arxiv_abs_url(href):
                return url
        return _arxiv_abs_url(_raw_text(_child(entry, "id")).strip())
    for rel, href in candidates:
        if rel in {"", "alternate"}:
            return href
    return candidates[0][1] if candidates else ""


def _arxiv_abs_url(url: str) -> str:
    try:
        canonical = canonical_url(url)
        parts = urlsplit(canonical)
        if (
            parts.hostname in {"arxiv.org", "www.arxiv.org", "export.arxiv.org"}
            and parts.username is None
            and parts.port in {None, 443 if parts.scheme == "https" else 80}
            and _ARXIV_ABS_PATH.fullmatch(parts.path)
        ):
            return canonical
    except ValueError:
        pass
    return ""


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
        return parsed.astimezone(UTC) if parsed.utcoffset() is not None else None
    except (ValueError, OverflowError):
        return None


def _parse_rfc2822(value: str) -> datetime | None:
    text = value.strip()
    if not text:
        return None
    try:
        parsed = parsedate_to_datetime(text)
        return parsed.astimezone(UTC) if parsed.utcoffset() is not None else None
    except (TypeError, ValueError, OverflowError):
        return None
