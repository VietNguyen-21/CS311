"""HTTP retrieval with per-hop public DNS, IP pinning, and robots checks."""

from __future__ import annotations

import zlib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from http.cookiejar import CookieJar, DefaultCookiePolicy
from threading import Event
from typing import Literal, Self
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import httpx

from veribrief.core.net import RequestBudget, Resolver, pin_request, resolve_public_host
from veribrief.core.text import canonical_url, is_safe_article_url

FetchCode = Literal["fetch_blocked", "robots_disallowed", "fetch_failed"]
_MESSAGES: dict[FetchCode, str] = {
    "fetch_blocked": "The URL is blocked by the fetch policy.",
    "robots_disallowed": "The site does not permit fetching this resource.",
    "fetch_failed": "The resource could not be fetched.",
}
_CONTENT_TYPES = (
    "text/html",
    "application/xhtml+xml",
    "text/plain",
    "text/markdown",
    "application/rss+xml",
    "application/atom+xml",
    "application/xml",
    "text/xml",
    "application/json",
)
_DEFAULT_ACCEPT = ", ".join(_CONTENT_TYPES)
_VALIDATORS = {"If-None-Match", "If-Modified-Since"}
_GZIP_WBITS = 16 + zlib.MAX_WBITS
# Small input slices also bound short-lived output from a single zlib call.
_GZIP_INPUT_SLICE = 16
_OriginKey = tuple[str, str, int | None]


class FetchError(Exception):
    def __init__(self, code: FetchCode) -> None:
        self.code = code
        super().__init__(_MESSAGES[code])


@dataclass(frozen=True)
class FetchResult:
    url: str
    status_code: int
    content: bytes
    content_type: str | None
    etag: str | None
    last_modified: str | None
    not_modified: bool


@dataclass(frozen=True)
class _Target:
    url: str
    pinned_url: str
    host: str
    authority: str
    origin: str
    origin_key: _OriginKey


class SafeFetcher:
    def __init__(
        self,
        *,
        transport: httpx.BaseTransport | None = None,
        resolver: Resolver = resolve_public_host,
        timeout: float = 10.0,
        max_bytes: int = 2_000_000,
        max_redirects: int = 5,
        user_agent: str = "VeriBrief/0.1",
    ) -> None:
        self._resolver = resolver
        self._timeout = timeout
        self._max_bytes = max_bytes
        self._max_redirects = max_redirects
        self._user_agent = user_agent
        self._robots: dict[_OriginKey, RobotFileParser] = {}
        self._client = httpx.Client(
            transport=transport,
            follow_redirects=False,
            timeout=timeout,
            trust_env=False,
            cookies=CookieJar(policy=DefaultCookiePolicy(allowed_domains=())),
            # HTTPX pools by IP here. Each hostname needs its own TLS handshake.
            limits=httpx.Limits(max_keepalive_connections=0),
        )

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def fetch(
        self,
        url: str,
        *,
        etag: str | None = None,
        last_modified: str | None = None,
        accept: str = _DEFAULT_ACCEPT,
        deadline: float | None = None,
        cancel: Event | None = None,
    ) -> FetchResult:
        headers = {"Accept": accept}
        if etag is not None:
            headers["If-None-Match"] = etag
        if last_modified is not None:
            headers["If-Modified-Since"] = last_modified
        return self._fetch(url, headers, RequestBudget(deadline, cancel))

    def _pin(self, url: str) -> _Target:
        try:
            canonical = canonical_url(url)
            parts = urlsplit(canonical)
            if parts.username is not None or not is_safe_article_url(canonical):
                raise ValueError
            original = httpx.URL(canonical)
            pinned, authority, host = pin_request(
                canonical, self._resolver, ascii_host=original.raw_host.decode("ascii")
            )
            origin = f"{original.scheme}://{authority}"
            # HTTPX normalizes default ports for origin comparisons. Keep explicit ports on the wire.
            origin_key = (original.scheme, host, original.port)
            return _Target(origin + original.raw_path.decode("ascii"), pinned, host, authority, origin, origin_key)
        except Exception:
            raise FetchError("fetch_blocked") from None

    def _robots_policy(self, target: _Target, budget: RequestBudget) -> RobotFileParser:
        if target.origin_key in self._robots:
            return self._robots[target.origin_key]
        parser = RobotFileParser()
        try:
            result = self._fetch(f"{target.origin}/robots.txt", {"Accept": "text/plain"}, budget, robots=True)
            if 400 <= result.status_code < 500:
                parser.allow_all = True
            else:
                parser.parse(result.content.decode("utf-8-sig", errors="replace").splitlines())
        except FetchError:
            parser.disallow_all = True
        self._robots[target.origin_key] = parser
        return parser

    def _fetch(
        self, url: str, headers: dict[str, str], budget: RequestBudget, *, robots: bool = False
    ) -> FetchResult:
        previous_origin = None
        try:
            for _ in range(self._max_redirects + 1):
                budget.timeout(self._timeout)
                target = self._pin(url)
                if previous_origin is not None and previous_origin != target.origin_key:
                    headers = {name: value for name, value in headers.items() if name not in _VALIDATORS}
                previous_origin = target.origin_key
                if not robots and not self._robots_policy(target, budget).can_fetch(
                    self._user_agent, target.url
                ):
                    raise FetchError("robots_disallowed")
                with self._client.stream(
                    "GET",
                    target.pinned_url,
                    headers={
                        **headers,
                        "Host": target.authority,
                        "User-Agent": self._user_agent,
                        "Accept-Encoding": "gzip, identity",
                    },
                    extensions={"sni_hostname": target.host},
                    timeout=budget.timeout(self._timeout),
                ) as response:
                    budget.timeout(self._timeout)
                    if response.has_redirect_location:
                        try:
                            url = urljoin(target.url, response.headers["Location"])
                        except ValueError:
                            raise FetchError("fetch_blocked") from None
                        continue
                    return self._result(target.url, response, budget, robots=robots)
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, zlib.error):
            raise FetchError("fetch_failed") from None
        raise FetchError("fetch_failed")

    def _result(self, url: str, response: httpx.Response, budget: RequestBudget, *, robots: bool) -> FetchResult:
        status = response.status_code
        media_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() or None
        content = b""
        if 200 <= status < 300:
            if not robots and media_type not in _CONTENT_TYPES:
                raise FetchError("fetch_failed")
            content = self._read(response, budget)
        elif not (400 <= status < 500 if robots else status == 304):
            raise FetchError("fetch_failed")
        return FetchResult(
            url=url,
            status_code=status,
            content=content,
            content_type=media_type,
            etag=response.headers.get("ETag"),
            last_modified=response.headers.get("Last-Modified"),
            not_modified=status == 304,
        )

    def _read(self, response: httpx.Response, budget: RequestBudget) -> bytes:
        length = response.headers.get("Content-Length")
        if length is not None and (
            not length.isascii() or not length.isdecimal() or int(length) > self._max_bytes
        ):
            raise FetchError("fetch_failed")
        encoding = response.headers.get("Content-Encoding", "identity").strip().lower()
        if encoding not in {"gzip", "identity"}:
            raise FetchError("fetch_failed")
        if response.is_stream_consumed:
            # Injected transports can supply a buffered identity response.
            if encoding != "identity" or len(response.content) > self._max_bytes:
                raise FetchError("fetch_failed")
            return response.content
        chunks = self._wire_chunks(response, budget)
        if encoding == "gzip":
            chunks = self._gunzip(chunks)
        content = bytearray()
        for chunk in chunks:
            content.extend(chunk)
        return bytes(content)

    def _wire_chunks(self, response: httpx.Response, budget: RequestBudget) -> Iterator[bytes]:
        total = 0
        for chunk in response.iter_raw():
            budget.timeout(self._timeout)
            total += len(chunk)
            if total > self._max_bytes:
                raise FetchError("fetch_failed")
            yield chunk

    def _gunzip(self, chunks: Iterable[bytes]) -> Iterator[bytes]:
        decoder = zlib.decompressobj(_GZIP_WBITS)
        remaining = self._max_bytes
        for chunk in chunks:
            for offset in range(0, len(chunk), _GZIP_INPUT_SLICE):
                pending = chunk[offset : offset + _GZIP_INPUT_SLICE]
                while pending:
                    if decoder.eof:
                        decoder = zlib.decompressobj(_GZIP_WBITS)
                    decoded = decoder.decompress(pending, max_length=remaining + 1)
                    if len(decoded) > remaining:
                        raise FetchError("fetch_failed")
                    if decoded:
                        remaining -= len(decoded)
                        yield decoded
                    pending = decoder.unused_data
        if not decoder.eof:
            raise FetchError("fetch_failed")
