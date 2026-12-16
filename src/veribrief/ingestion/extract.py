"""Extract plain text and metadata from HTML documents and fragments."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from html.parser import HTMLParser

from veribrief.core.text import normalize

_REGIONS = ("article", "main", "body")
_INERT = {"script", "style", "noscript", "template", "svg", "iframe"}
_OMIT = _INERT | {"nav", "header", "footer", "form"}
_BLOCKS = set(_REGIONS) | {
    "address",
    "blockquote",
    "br",
    "caption",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "li",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "td",
    "th",
    "tr",
    "ul",
}
_MARKUP_TYPES = {
    "text/html",
    "application/xhtml+xml",
    "application/rss+xml",
    "application/atom+xml",
    "application/xml",
    "text/xml",
}


@dataclass(frozen=True)
class ExtractedText:
    text: str
    title: str | None = None
    language: str | None = None
    published_at: datetime | None = None


def _aware_date(value: str | None) -> datetime | None:
    if value:
        try:
            timestamp = datetime.fromisoformat(value.strip())
            return timestamp if timestamp.utcoffset() is not None else None
        except ValueError:
            pass
    return None


class _Extractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._omitted: list[str] = []
        self._active: list[str] = []
        self._parts: dict[str, list[str | None]] = {"fragment": []}
        self._in_head = False
        self._in_title = False
        self._title: list[str] = []
        self._og_title: str | None = None
        self._language: str | None = None
        self._published: datetime | None = None
        self._first_time: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _OMIT:
            if not self._omitted:
                self._append(None)
            self._omitted.append(tag)
        if self._omitted:
            if tag == "time" and _INERT.isdisjoint(self._omitted):
                self._metadata(tag, dict(attrs))
            return
        if tag in _REGIONS:
            self._active.append(tag)
            self._parts.setdefault(tag, [])
        if tag in _BLOCKS:
            self._append(None)
        self._metadata(tag, dict(attrs))

    def _metadata(self, tag: str, attrs: dict[str, str | None]) -> None:
        if tag == "head":
            self._in_head = True
        elif tag == "title":
            self._in_title = True
        elif tag == "html":
            self._language = (attrs.get("lang") or "").strip().split("-", 1)[0].lower() or None
        elif tag == "meta":
            prop = (attrs.get("property") or attrs.get("name") or "").lower()
            if prop == "og:title" and self._og_title is None:
                self._og_title = normalize(attrs.get("content") or "") or None
            elif prop == "article:published_time" and self._published is None:
                self._published = _aware_date(attrs.get("content"))
        elif tag == "time" and self._first_time is None:
            self._first_time = attrs.get("datetime")

    def handle_endtag(self, tag: str) -> None:
        if self._omitted:
            if tag == self._omitted[-1]:
                self._omitted.pop()
            return
        if tag == "title":
            self._in_title = False
        elif tag == "head":
            self._in_head = False
        if tag in _BLOCKS:
            self._append(None)
        if self._active and tag == self._active[-1]:
            self._active.pop()

    def handle_data(self, data: str) -> None:
        if self._omitted:
            return
        if self._in_title:
            self._title.append(data)
        elif not self._in_head:
            self._append(data)

    def parse_marked_section(self, i: int, report: int = 1) -> int:
        # Python 3.11 raises on unknown declaration names in otherwise parseable pages.
        try:
            return super().parse_marked_section(i, report)
        except AssertionError:
            return self.parse_bogus_comment(i, report)

    def _append(self, part: str | None) -> None:
        self._parts["fragment"].append(part)
        for tag in set(self._active):
            self._parts[tag].append(part)

    def result(self) -> ExtractedText:
        region = next((tag for tag in _REGIONS if tag in self._parts), "fragment")
        return ExtractedText(
            text=_paragraphs(self._parts[region]),
            title=normalize("".join(self._title)) or self._og_title,
            language=self._language,
            published_at=self._published or _aware_date(self._first_time),
        )


def _paragraphs(parts: list[str | None]) -> str:
    paragraphs: list[str] = []
    line: list[str] = []
    for part in parts:
        if part is not None:
            line.append(part)
        elif line:
            paragraphs.append(normalize("".join(line)))
            line.clear()
    paragraphs.append(normalize("".join(line)))
    return "\n".join(filter(None, paragraphs))


def extract_html(html: str) -> ExtractedText:
    parser = _Extractor()
    parser.feed(html)
    parser.close()
    return parser.result()


def normalize_lines(text: str) -> str:
    return "\n".join(filter(None, map(normalize, text.splitlines())))


def extract_document(content: bytes, media_type: str | None) -> ExtractedText:
    text = content.decode("utf-8-sig", errors="replace")
    if media_type in _MARKUP_TYPES:
        return extract_html(text)
    return ExtractedText(normalize_lines(text))
