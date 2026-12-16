"""HTTP retrieval with per-hop public DNS, IP pinning, and robots checks."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from http.cookiejar import CookieJar, DefaultCookiePolicy
from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import Literal, Self
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import httpx

from veribrief.core.net import resolve_public_host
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
_Resolver = Callable[[str], Iterable[IPv4Address | IPv6Address | str]]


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
    pinned_url: httpx.URL
    host: str
    authority: str

    @property
    def origin(self) -> str:
        return f"{self.pinned_url.scheme}://{self.authority}"


class SafeFetcher:
    def __init__(
        self,
        *,
        transport: httpx.BaseTransport | None = None,
        resolver: _Resolver = resolve_public_host,
        timeout: float = 10.0,
        max_bytes: int = 2_000_000,
        max_redirects: int = 5,
        user_agent: str = "VeriBrief/0.1",
    ) -> None:
        self._resolver = resolver
        self._max_bytes = max_bytes
        self._max_redirects = max_redirects
        self._user_agent = user_agent
        self._robots: dict[str, RobotFileParser] = {}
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
    ) -> FetchResult:
        headers = {"Accept": accept}
        if etag is not None:
            headers["If-None-Match"] = etag
        if last_modified is not None:
            headers["If-Modified-Since"] = last_modified
        return self._fetch(url, headers)

    def _pin(self, url: str) -> _Target:
        try:
            canonical = canonical_url(url)
            parts = urlsplit(canonical)
            if parts.username is not None or not is_safe_article_url(canonical):
                raise ValueError
            port = parts.port
            original = httpx.URL(canonical)
            host = original.raw_host.decode("ascii")
            ip = ip_address(next(iter(self._resolver(host))))
            authority = f"[{host}]" if ":" in host else host
            if port is not None:
                authority = f"{authority}:{port}"
            return _Target(canonical, original.copy_with(host=str(ip)), host, authority)
        except Exception:
            raise FetchError("fetch_blocked") from None

    def _robots_policy(self, origin: str) -> RobotFileParser:
        if origin in self._robots:
            return self._robots[origin]
        parser = RobotFileParser()
        try:
            result = self._fetch(f"{origin}/robots.txt", {"Accept": "text/plain"}, robots=True)
            if 400 <= result.status_code < 500:
                parser.allow_all = True
            else:
                parser.parse(result.content.decode("utf-8-sig", errors="replace").splitlines())
        except FetchError:
            parser.disallow_all = True
        self._robots[origin] = parser
        return parser

    def _fetch(self, url: str, headers: dict[str, str], *, robots: bool = False) -> FetchResult:
        try:
            for _ in range(self._max_redirects + 1):
                target = self._pin(url)
                if not robots and not self._robots_policy(target.origin).can_fetch(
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
                        "Accept-Encoding": "gzip",
                    },
                    extensions={"sni_hostname": target.host},
                ) as response:
                    if response.has_redirect_location:
                        try:
                            url = urljoin(target.url, response.headers["Location"])
                        except ValueError:
                            raise FetchError("fetch_blocked") from None
                        continue
                    return self._result(target.url, response, robots=robots)
        except (httpx.HTTPError, httpx.InvalidURL, ValueError):
            raise FetchError("fetch_failed") from None
        raise FetchError("fetch_failed")

    def _result(self, url: str, response: httpx.Response, *, robots: bool) -> FetchResult:
        status = response.status_code
        media_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() or None
        content = b""
        if 200 <= status < 300:
            if not robots and media_type not in _CONTENT_TYPES:
                raise FetchError("fetch_failed")
            content = self._read(response)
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

    def _read(self, response: httpx.Response) -> bytes:
        if int(response.headers.get("Content-Length", 0)) > self._max_bytes:
            raise FetchError("fetch_failed")
        if response.headers.get("Content-Encoding", "identity").strip().lower() not in {"gzip", "identity"}:
            raise FetchError("fetch_failed")
        content = bytearray()
        for chunk in response.iter_bytes():
            if len(content) + len(chunk) > self._max_bytes:
                raise FetchError("fetch_failed")
            content.extend(chunk)
        return bytes(content)
