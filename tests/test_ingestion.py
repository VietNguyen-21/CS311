from __future__ import annotations

import gzip
import ipaddress
import socket
import tracemalloc
from datetime import UTC, datetime, timedelta
from itertools import repeat
from time import perf_counter

import httpx
import pytest

from veribrief.core.models import Claim, stable_id
from veribrief.core.net import resolve_public_host
from veribrief.core.text import normalize
from veribrief.ingestion.extract import extract_html
from veribrief.ingestion.fetcher import FetchError, SafeFetcher
from veribrief.ingestion.inputs import (
    IngestionError,
    from_paste_text,
    from_pasted_articles,
    from_upload,
    from_web,
)
from veribrief.rag.decisions import source_evidence, validate_evidence

NOW = datetime(2026, 12, 16, tzinfo=UTC)
URL = "https://origin.example/story"
TEXT = "VeriBrief indexes each source sentence. The resulting citations can be verified."
PUBLIC_IP = ipaddress.ip_address("8.8.8.8")


def public_resolver(_host):
    return [PUBLIC_IP]


def fetcher_for(handler, *, resolver=public_resolver, **options):
    return SafeFetcher(transport=httpx.MockTransport(handler), resolver=resolver, **options)


def text_response(text=TEXT, status=200):
    return httpx.Response(status, text=text, headers={"Content-Type": "text/plain"})


def unexpected_request(_request):
    pytest.fail("A blocked host reached the transport")


@pytest.mark.parametrize("address", ["10.0.0.1", "127.0.0.1", "169.254.169.254", "::ffff:127.0.0.1"])
def test_fetch_blocks_non_public_dns_answers_before_robots(monkeypatch, address):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_: [(None, None, None, "", (address, 443))])
    with fetcher_for(unexpected_request, resolver=resolve_public_host) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
    assert error.value.code == "fetch_blocked"


@pytest.mark.parametrize(
    "url", ["file:///tmp/story", "https://name:secret@origin.example", "https://@origin.example"]
)
def test_fetch_blocks_invalid_urls(url):
    with fetcher_for(unexpected_request) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(url)
    assert error.value.code == "fetch_blocked"


def test_redirect_hosts_are_checked_before_contact():
    hosts = []

    def resolver(host):
        hosts.append(host)
        if host == "blocked.example":
            raise ValueError("Untrusted DNS error detail")
        return [PUBLIC_IP]

    def route(request):
        assert request.headers["Host"] == "origin.example"
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(302, headers={"Location": "https://blocked.example/story"})

    with fetcher_for(route, resolver=resolver) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
    assert error.value.code == "fetch_blocked"
    assert hosts == ["origin.example", "origin.example", "blocked.example"]


@pytest.mark.parametrize("loop", [True, False])
def test_redirect_loop_and_long_chain_respect_budget(loop):
    paths = []

    def route(request):
        path = request.url.path
        if path == "/robots.txt":
            return httpx.Response(404)
        paths.append(path)
        location = "/1" if loop else f"/{int(path[1:]) + 1}"
        return httpx.Response(302, headers={"Location": location})

    with fetcher_for(route, max_redirects=2) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch("https://origin.example/0")
    assert error.value.code == "fetch_failed"
    assert paths[0] == "/0"
    assert len(paths) <= 3
    if not loop:
        assert paths == ["/0", "/1", "/2"]


@pytest.mark.parametrize("ip", ["8.8.8.8", "2606:4700:4700::1111"])
def test_every_request_pins_the_first_ip_and_preserves_http_and_tls_identity(ip):
    requests = []

    def route(request):
        requests.append(request)
        assert request.url.host == ip
        assert request.headers["Host"] == "origin.example:8443"
        assert request.extensions["sni_hostname"] == "origin.example"
        assert request.extensions["timeout"]["read"] == 3.0
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if request.url.path == "/initial":
            return httpx.Response(301, headers={"Location": "./story?utm_source=tracking&chapter=1#details"})
        return text_response()

    def resolver(host):
        assert host == "origin.example"
        other = "1.1.1.1" if ipaddress.ip_address(ip).version == 4 else "2606:4700:4700::1001"
        return [ipaddress.ip_address(ip), ipaddress.ip_address(other)]

    with fetcher_for(route, resolver=resolver, timeout=3.0) as fetcher:
        result = fetcher.fetch("https://origin.example:8443/initial")
    assert result.url == "https://origin.example:8443/story?chapter=1"
    assert result.content == TEXT.encode()
    assert [request.url.path for request in requests] == ["/robots.txt", "/initial", "/story"]


@pytest.mark.parametrize(
    "status,code", [(200, "robots_disallowed"), (404, None), (500, "fetch_failed")]
)
def test_robots_policy_and_cache(status, code):
    paths = []

    def route(request):
        paths.append(request.url.path)
        if request.url.path == "/robots.txt":
            return text_response("User-agent: VeriBrief\nDisallow: /story", status)
        return text_response()

    with fetcher_for(route) as fetcher:
        for _ in range(2):
            if code is None:
                assert fetcher.fetch(URL).status_code == 200
            else:
                with pytest.raises(FetchError) as error:
                    fetcher.fetch(URL)
                assert error.value.code == code
    expected = {
        (200, "robots_disallowed"): ["/robots.txt"],
        (404, None): ["/robots.txt", "/story", "/story"],
        (500, "fetch_failed"): ["/robots.txt", "/robots.txt"],
    }[(status, code)]
    assert paths == expected


def test_robots_override_keeps_ssrf_guard_and_does_not_change_the_default():
    paths = []

    def resolver(host):
        if host == "blocked.example":
            raise ValueError("Untrusted DNS error detail")
        return [PUBLIC_IP]

    def route(request):
        paths.append(request.url.path)
        if request.url.path == "/robots.txt":
            return text_response("User-agent: *\nDisallow: /story")
        if request.url.path == "/redirect":
            return httpx.Response(302, headers={"Location": "https://blocked.example/story"})
        return text_response()

    with fetcher_for(route, resolver=resolver) as fetcher:
        assert fetcher.fetch(URL, respect_robots=False).status_code == 200
        with pytest.raises(FetchError) as error:
            fetcher.fetch("https://origin.example/redirect", respect_robots=False)
        assert error.value.code == "fetch_blocked"
        assert paths == ["/story", "/redirect"]
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
        assert error.value.code == "robots_disallowed"
        assert paths == ["/story", "/redirect", "/robots.txt"]


def test_robots_is_checked_at_redirect_destination():
    def route(request):
        if request.url.path == "/robots.txt":
            return text_response("User-agent: *\nDisallow: /restricted")
        assert request.url.path == "/story"
        return httpx.Response(302, headers={"Location": "/restricted"})

    with fetcher_for(route) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
    assert error.value.code == "robots_disallowed"


@pytest.mark.parametrize(
    "network_error,code", [(True, "fetch_failed"), (False, "fetch_blocked")]
)
def test_robots_network_failure_is_fetch_failed_and_guard_failure_stays_blocked(network_error, code):
    def resolver(host):
        if host == "blocked.example":
            raise ValueError("Untrusted DNS error detail")
        return [PUBLIC_IP]

    def route(request):
        assert request.url.path == "/robots.txt"
        assert request.headers["Host"] == "origin.example"
        if network_error:
            raise httpx.ConnectError("Untrusted connection detail")
        return httpx.Response(302, headers={"Location": "https://blocked.example/robots.txt"})

    with fetcher_for(route, resolver=resolver) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
    assert error.value.code == code


class RecordingStream(httpx.SyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False
        self.seen = 0

    def __iter__(self):
        for chunk in self.chunks:
            self.seen += 1
            yield chunk

    def close(self):
        self.closed = True


@pytest.mark.parametrize("mode", ["declared", "streamed", "gzip", "media_type"])
def test_fetch_rejects_oversize_and_disallowed_content(mode):
    headers = {"Content-Type": "text/plain"}
    chunks = [b"a" * 100, b"b" * 100, b"should remain unread"]
    if mode == "declared":
        headers["Content-Length"] = "200"
    elif mode == "gzip":
        compressed = gzip.compress(b"a" * 10_000)
        headers.update({"Content-Encoding": "gzip", "Content-Length": str(len(compressed))})
        chunks = [compressed]
    elif mode == "media_type":
        headers["Content-Type"] = "image/png"
    stream = RecordingStream(chunks)

    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, headers=headers, stream=stream)

    with fetcher_for(route, max_bytes=150) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
    assert error.value.code == "fetch_failed"
    assert stream.closed
    assert stream.seen == {"declared": 0, "streamed": 2, "gzip": 1, "media_type": 0}[mode]


def test_conditional_304_has_validators_and_no_body():
    last_modified = "Tue, 15 Dec 2026 00:00:00 GMT"

    def route(request):
        if request.url.path == "/robots.txt":
            assert "If-None-Match" not in request.headers
            return httpx.Response(404)
        assert request.headers["If-None-Match"] == '"old"'
        assert request.headers["If-Modified-Since"] == last_modified
        assert request.headers["Accept"] == "text/plain"
        return httpx.Response(304, headers={"ETag": '"new"', "Last-Modified": last_modified})

    with fetcher_for(route) as fetcher:
        result = fetcher.fetch(URL, etag='"old"', last_modified=last_modified, accept="text/plain")
    assert result.not_modified
    assert result.status_code == 304
    assert result.content == b""
    assert result.etag == '"new"'
    assert result.last_modified == last_modified


def test_fetch_errors_are_constant_and_omit_url_body_and_exception_details():
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if request.url.path == "/first-secret":
            raise httpx.ConnectError("secret network detail")
        return text_response("secret body detail", 403)

    with fetcher_for(route) as fetcher:
        messages = []
        for path in ("first-secret", "second-secret"):
            with pytest.raises(FetchError) as error:
                fetcher.fetch(f"https://origin.example/{path}")
            assert error.value.code == "fetch_failed"
            messages.append(str(error.value))
    assert messages[0] == messages[1] == str(FetchError("fetch_failed"))
    assert "secret" not in messages[0]
    assert (
        len({str(FetchError(code)) for code in ("fetch_failed", "robots_disallowed", "fetch_blocked")}) == 3
    )


def test_html_extraction_prefers_article_and_drops_hidden_and_boilerplate_elements():
    html = """
    <html lang="VI-vn"><head><title>  A &amp; B </title>
    <meta property="og:title" content="Other title">
    <meta property="article:published_time" content="2026-12-15T07:00:00+07:00"></head>
    <body>Body only<main>Main only<article><header>Hidden</header><nav>Hidden</nav>
    <time datetime="2026-12-15T01:00:00Z"></time>
    <p>First <strong>part</strong> &amp; company</p><p>second&nbsp;part<br>third part</p>
    <script>Hidden</script><style>Hidden</style><noscript>Hidden</noscript><template>Hidden</template>
    <svg><title>Hidden</title></svg><iframe>Hidden</iframe><form>Hidden</form><footer>Hidden</footer>
    </article></main></body></html>
    """
    result = extract_html(html)
    assert result.text == "First part & company\nsecond part\nthird part"
    assert result.title == "A & B"
    assert result.language == "vi"
    assert result.published_at == datetime(2026, 12, 15, tzinfo=UTC)
    assert "<" not in result.text and ">" not in result.text


def test_html_extraction_fallbacks_and_timezone_requirement():
    result = extract_html("""
        <meta property="og:title" content="Fallback &amp; headline"><body>Outside<main>
        <time datetime="2026-12-15T07:00:00"></time>Inside the main section</main></body>
        """)
    assert result.title == "Fallback & headline"
    assert result.text == "Inside the main section"
    assert result.published_at is None
    assert extract_html("<body><p>Body text</p></body>").text == "Body text"
    assert extract_html("<p>Feed <b>fragment</b></p>").text == "Feed fragment"


def test_html_date_survives_header_removal_and_unknown_declarations_are_ignored():
    result = extract_html(
        '<article><header><time datetime="2026-12-15T07:00:00Z">Date to drop</time></header>'
        "<p>Before <![bogus]> after</p></article>"
    )
    assert result.published_at == datetime(2026, 12, 15, 7, tzinfo=UTC)
    assert result.text == "Before after"


def test_paste_and_bom_upload_share_content_but_use_separate_identity():
    raw = f"  {TEXT}\n"
    pasted, paste_warnings = from_paste_text(raw, now=NOW)
    uploaded, upload_warnings = from_upload("notes.MD", b"\xef\xbb\xbf" + raw.encode(), now=NOW)
    assert paste_warnings == upload_warnings == []
    paste, upload = pasted[0], uploaded[0]
    for article, origin in ((paste, "paste"), (upload, "upload")):
        assert article.origin_type == origin
        assert article.id == stable_id(f"{origin}\n{normalize(raw)}", "a_")
        assert article.url == f"veribrief://{origin}/{article.id}"
        assert article.published_at == article.fetched_at == NOW
        assert normalize(article.content) == TEXT
        assert "\ufeff" not in article.content
    assert (paste.title, paste.source) == ("VeriBrief indexes each source sentence.", "Pasted text")
    assert (upload.title, upload.source) == ("notes.MD", "notes.MD")


@pytest.mark.parametrize(
    "filename", ["program.exe", "../notes.txt", "dir\\notes.md", "C:notes.txt", "/notes.txt"]
)
def test_upload_rejects_unsupported_or_unsafe_filenames(filename):
    with pytest.raises(IngestionError) as error:
        from_upload(filename, TEXT.encode(), now=NOW)
    assert error.value.code == "unsupported_media_type"


def test_invalid_utf8_and_payload_limits():
    for operation in (
        lambda: from_upload("notes.txt", b"\xff", now=NOW),
        lambda: from_paste_text("\udcff" * 30, now=NOW),
    ):
        with pytest.raises(IngestionError) as error:
            operation()
        assert error.value.code == "invalid_encoding"
    for operation in (
        lambda: from_paste_text("x" * 200_001, now=NOW),
        lambda: from_upload("notes.txt", b"x" * 1_000_001, now=NOW),
    ):
        with pytest.raises(IngestionError) as error:
            operation()
        assert error.value.code == "payload_too_large"


def test_short_paste_and_upload_emit_only_code_and_index():
    expected = ([], [{"code": "content_too_short", "index": 0}])
    assert from_paste_text("  short   ", now=NOW) == expected
    assert from_upload("note.txt", b"  short   ", now=NOW) == expected


def test_paste_minimum_length_is_measured_after_unicode_normalization():
    raw = "\ufb03" * 10
    articles, warnings = from_paste_text(raw, now=NOW)
    assert warnings == []
    assert articles[0].content == "ffi" * 10
    assert articles[0].id == stable_id(f"paste\n{normalize(raw)}", "a_")


def test_pasted_articles_preserve_metadata_drop_future_dates_and_deduplicate():
    earlier = NOW - timedelta(days=1)
    articles, warnings = from_pasted_articles(
        [
            {"title": "First", "content": TEXT, "published_at": earlier},
            {"title": "Duplicate", "content": f" \n{TEXT} "},
            {
                "content": "Future article content exceeds thirty characters.",
                "published_at": NOW + timedelta(1),
            },
            {"content": "short"},
        ],
        now=NOW,
    )
    assert len(articles) == 1
    assert (articles[0].title, articles[0].source, articles[0].published_at) == (
        "First",
        "Pasted text",
        earlier,
    )
    assert warnings == [{"code": "future_dated", "index": 2}, {"code": "content_too_short", "index": 3}]


def test_web_uses_final_canonical_url_and_continues_after_failures():
    def route(request):
        match request.url.path:
            case "/robots.txt" | "/missing":
                return httpx.Response(404)
            case "/alias":
                return httpx.Response(302, headers={"Location": "/story?utm_source=x"})
            case "/future":
                html = f'<title>Future</title><article><time datetime="2026-12-17T00:00:00Z">{TEXT}</time></article>'
            case _:
                html = f'<html lang="en-US"><title>Story</title><article>{TEXT}</article></html>'
        return httpx.Response(200, text=html, headers={"Content-Type": "text/html; charset=utf-8"})

    with fetcher_for(route) as fetcher:
        articles, warnings = from_web(
            fetcher,
            [f"https://origin.example/{name}" for name in ("missing", "alias", "story", "future")],
            now=NOW,
        )
    assert len(articles) == 1
    article = articles[0]
    assert (article.id, article.url, article.source) == (stable_id(URL, "a_"), URL, "origin.example")
    assert (article.title, article.content, article.language, article.published_at) == (
        "Story",
        TEXT,
        "en",
        NOW,
    )
    assert (article.origin_type, article.content_kind) == ("web", "full_text")
    assert warnings == [{"code": "fetch_failed", "index": 0}, {"code": "future_dated", "index": 3}]


def test_from_web_rejects_extracted_text_with_nul():
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return text_response(TEXT.replace(". ", ".\x00 ", 1))

    with fetcher_for(route) as fetcher:
        articles, warnings = from_web(fetcher, [URL], now=NOW)
    assert articles == []
    assert warnings == [{"code": "content_too_short", "index": 0}]


def test_supported_claim_passes_evidence_gate_for_synthetic_paste_url():
    article = from_paste_text(TEXT, now=NOW)[0][0]
    evidence = source_evidence(article, 1)
    claim = Claim(id="cl_1", text=evidence.quote, verdict="supported", evidence=[evidence])
    assert evidence.url.startswith("veribrief://paste/")
    assert validate_evidence(claim, {article.id: article})


@pytest.mark.parametrize("path", ["/folder/../story", "/start"])
def test_robots_uses_effective_path_for_direct_and_redirected_urls(path):
    def route(request):
        if request.url.path == "/robots.txt":
            return text_response("User-agent: *\nDisallow: /story")
        if request.url.path == "/start":
            return httpx.Response(302, headers={"Location": "https://origin.example/folder/../story"})
        pytest.fail("The transport received a disallowed path")

    with fetcher_for(route) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(f"https://origin.example{path}")
    assert error.value.code == "robots_disallowed"


def test_effective_web_url_and_identity_agree_for_aliases_and_redirects():
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if request.url.path == "/start":
            return httpx.Response(302, headers={"Location": "https://origin.example/folder/../story"})
        assert request.url.path == "/story"
        return text_response()

    paths = ["/folder/../story", "/start", "/story"]
    with fetcher_for(route) as fetcher:
        articles, warnings = from_web(fetcher, [f"https://origin.example{path}" for path in paths], now=NOW)
    assert warnings == []
    assert [(article.url, article.id) for article in articles] == [(URL, stable_id(URL, "a_"))]


def test_relative_redirect_resolves_against_effective_path():
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if request.url.path == "/":
            return httpx.Response(302, headers={"Location": "story"})
        assert request.url.path == "/story"
        return text_response()

    with fetcher_for(route) as fetcher:
        assert fetcher.fetch("https://origin.example/folder/..").url == URL


@pytest.mark.parametrize("robots", [False, True], ids=["article", "robots"])
def test_gzip_overflow_stays_near_byte_budget_and_closes_early(robots):
    cap = 2_000_000
    compressed = gzip.compress(b"a" * 3_000_000)
    stream = RecordingStream([compressed, b"unread"])

    def route(request):
        if not robots and request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.url.path == ("/robots.txt" if robots else "/story")
        return httpx.Response(
            200, headers={"Content-Type": "text/plain", "Content-Encoding": "gzip"}, stream=stream
        )

    with fetcher_for(route, max_bytes=cap) as fetcher:
        tracemalloc.start()
        try:
            with pytest.raises(FetchError) as error:
                fetcher.fetch(URL)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()

    assert error.value.code == "fetch_failed"
    assert stream.closed and stream.seen == 1
    assert peak < cap + 256_000


@pytest.mark.parametrize(
    "kind", ["raw_overflow", "truncated", "trailing", "negative_length", "bad_length", "deflate"]
)
def test_rejects_incomplete_or_invalid_gzip_and_invalid_wire_bounds(kind):
    compressed = gzip.compress(b"a")
    encoding = "gzip"
    chunks = [compressed]
    length = None
    if kind == "raw_overflow":
        large_wire = gzip.compress(b"a" * 64, compresslevel=0)
        chunks = [large_wire[:64], large_wire[64:]]
    elif kind == "truncated":
        chunks = [compressed[:-1]]
    elif kind == "trailing":
        chunks = [compressed + b"tail"]
    elif kind == "negative_length":
        length = "-1"
    elif kind == "bad_length":
        length = "+21"
    else:
        encoding = "deflate"
    headers = {"Content-Type": "text/plain", "Content-Encoding": encoding}
    if length is not None:
        headers["Content-Length"] = length
    stream = RecordingStream(chunks)

    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, headers=headers, stream=stream)

    with fetcher_for(route, max_bytes=64) as fetcher:
        with pytest.raises(FetchError) as error:
            fetcher.fetch(URL)
    assert error.value.code == "fetch_failed"
    assert stream.closed


def test_split_gzip_stream_at_decoded_limit_is_accepted():
    content = TEXT.encode() * 4
    compressed = gzip.compress(content)
    stream = RecordingStream([compressed[i : i + 3] for i in range(0, len(compressed), 3)])

    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.headers["Accept-Encoding"] == "gzip, identity"
        return httpx.Response(
            200, headers={"Content-Type": "text/plain", "Content-Encoding": "gzip"}, stream=stream
        )

    with fetcher_for(route, max_bytes=len(content)) as fetcher:
        assert fetcher.fetch(URL).content == content


@pytest.mark.parametrize("section", ["article", "header"])
def test_extractor_work_stays_bounded_with_deep_nesting(section):
    depth = 20_000
    elements = ["<br>"] if section == "article" else ["<time></time>"] * depth
    html = f"<{section}>" * depth + "".join(elements) + f"</{section}>" * depth + "<body>Visible</body>"
    if section == "article":
        html = html.replace("<br>", "<br>Visible", 1)
    start = perf_counter()
    result = extract_html(html)
    assert result.text == "Visible"
    assert perf_counter() - start < 3.0


def test_web_uses_fetch_time_when_html_date_cannot_be_converted_to_utc():
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        html = f'<article><time datetime="0001-01-01T00:00:00+01:00">{TEXT}</time></article>'
        return httpx.Response(200, text=html, headers={"Content-Type": "text/html"})

    with fetcher_for(route) as fetcher:
        articles, warnings = from_web(fetcher, [URL], now=NOW)
    assert warnings == []
    assert articles[0].published_at == NOW


def test_conditional_validators_stop_at_origin_change_and_never_reach_robots():
    tag = '"opaque"'
    modified = "Tue, 15 Dec 2026 00:00:00 GMT"
    seen = []

    def route(request):
        host, path = request.headers["Host"], request.url.path
        seen.append(
            (host, path, request.headers.get("If-None-Match"), request.headers.get("If-Modified-Since"))
        )
        if path == "/robots.txt":
            return httpx.Response(404)
        if path == "/story":
            return httpx.Response(302, headers={"Location": "https://origin.example:443/same"})
        if path == "/same":
            return httpx.Response(302, headers={"Location": "https://other.example/return"})
        if path == "/return":
            return httpx.Response(302, headers={"Location": "https://origin.example/final"})
        return text_response()

    with fetcher_for(route) as fetcher:
        assert fetcher.fetch(URL, etag=tag, last_modified=modified).status_code == 200
    assert seen == [
        ("origin.example", "/robots.txt", None, None),
        ("origin.example", "/story", tag, modified),
        ("origin.example:443", "/same", tag, modified),
        ("other.example", "/robots.txt", None, None),
        ("other.example", "/return", None, None),
        ("origin.example", "/final", None, None),
    ]


def test_identity_body_at_byte_limit_uses_bounded_memory_when_fragmented():
    cap = 2_000_000
    one_byte = b"a"
    body = one_byte * cap

    class BodyStream(httpx.SyncByteStream):
        def __init__(self, chunk, count):
            self.chunk = chunk
            self.count = count

        def __iter__(self):
            return repeat(self.chunk, self.count)

    def peak_for(chunk, count):
        def route(request):
            if request.url.path == "/robots.txt":
                return httpx.Response(404)
            return httpx.Response(
                200, headers={"Content-Type": "text/plain"}, stream=BodyStream(chunk, count)
            )

        with fetcher_for(route, max_bytes=cap) as fetcher:
            tracemalloc.start()
            try:
                result = fetcher.fetch(URL)
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
        assert result.content == body
        return peak

    contiguous_peak = peak_for(body, 1)
    fragmented_peak = peak_for(one_byte, cap)
    assert fragmented_peak < cap * 3
    assert fragmented_peak < contiguous_peak + cap


@pytest.mark.parametrize(
    "timestamp",
    [
        datetime.fromisoformat("0001-01-01T00:00:00+01:00"),
        datetime.fromisoformat("9999-12-31T23:59:59-01:00"),
    ],
)
def test_paste_rejects_dates_outside_utc_range(timestamp):
    with pytest.raises(IngestionError) as error:
        from_pasted_articles([{"content": TEXT, "published_at": timestamp}], now=NOW)
    assert error.value.code == "invalid_request"
