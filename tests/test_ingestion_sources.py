from __future__ import annotations

import ipaddress
from datetime import UTC, datetime

import httpx
import pytest

from veribrief.core.models import Source, stable_id
from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.ingestion.sources import fetch_source, source_url

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
PUBLIC_IP = ipaddress.ip_address("8.8.8.8")
BODY = (
    "Researchers released a detailed report on evaluation methods today. "
    "The findings were reviewed by several independent teams."
)
RSS_DATE = "Tue, 15 Dec 2026 07:00:00 GMT"
RSS_PUBLISHED = datetime(2026, 12, 15, 7, 0, tzinfo=UTC)


def public_resolver(_host):
    return [PUBLIC_IP]


def make_source(kind, locator, name=""):
    return Source(id="src-1", kind=kind, locator=locator, name=name)


def fetcher_for(handler):
    return SafeFetcher(transport=httpx.MockTransport(handler), resolver=public_resolver)


def feed_handler(feed: bytes, content_type="application/rss+xml", **extra):
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.url.path == extra.get("path", "/feed.xml")
        return httpx.Response(
            200, content=feed, headers={"Content-Type": content_type, **extra.get("headers", {})}
        )

    return route


def rss_feed(items: str, language="en-US") -> bytes:
    lang = f"<language>{language}</language>" if language else ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f"<rss version=\"2.0\"><channel><title>Daily</title>{lang}{items}</channel></rss>"
    ).encode()


def rss_item(title, link, description=BODY, date=RSS_DATE):
    return (
        f"<item><title>{title}</title><link>{link}</link>"
        f"<description><![CDATA[{description}]]></description><pubDate>{date}</pubDate></item>"
    )


def fetch_with(handler, source, **kwargs):
    with fetcher_for(handler) as fetcher:
        return fetch_source(fetcher, source, now=NOW, **kwargs)


def test_source_url_maps_each_kind():
    assert (
        source_url(make_source("rss", "https://Example.com/feed?utm_source=x&id=1#frag"))
        == "https://example.com/feed?id=1"
    )
    assert source_url(make_source("web", "https://example.com/story")) == "https://example.com/story"
    assert (
        source_url(make_source("github", "octo/hello-world_2.0"))
        == "https://api.github.com/repos/octo/hello-world_2.0/releases?per_page=10"
    )
    assert source_url(make_source("arxiv", "cs.CL")) == (
        "https://export.arxiv.org/api/query?search_query=cat:cs.CL"
        "&sortBy=submittedDate&sortOrder=descending&max_results=20"
    )
    assert "cat:cs&" in source_url(make_source("arxiv", "cs"))


@pytest.mark.parametrize(
    "kind,locator",
    [
        ("rss", "ftp://example.com/feed"),
        ("rss", "example.com/feed"),
        ("web", "https://user:pass@example.com/story"),
        ("github", "../evil"),
        ("github", "owner/../../evil"),
        ("github", "owner/repo/extra"),
        ("github", "owner/repo?per_page=1"),
        ("github", "owner repo"),
        ("arxiv", "cs.CL&sortBy=ascending"),
        ("arxiv", "cs.CL?max_results=1"),
        ("arxiv", "CS.CL"),
        ("arxiv", "cs.CL.extra"),
        ("arxiv", "../cs"),
    ],
)
def test_source_url_rejects_invalid_locators_with_constant_message(kind, locator):
    with pytest.raises(ValueError) as error:
        source_url(make_source(kind, locator))
    assert str(error.value) == "Invalid source locator."
    assert locator not in str(error.value)


def test_rss_happy_path_strips_html_and_stamps_source_fields():
    feed = rss_feed(
        rss_item(
            "First story",
            "https://news.example/first?utm_source=x",
            "<p>First <strong>report</strong> &amp; company findings were reviewed in detail.</p>"
            "<script>evil()</script>",
        )
        + rss_item("Second story", "https://news.example/second", BODY)
    )
    result = fetch_with(feed_handler(feed), make_source("rss", "https://origin.example/feed.xml", "Daily"))
    assert result.warnings == []
    assert len(result.articles) == 2
    first, second = result.articles
    assert first.content == "First report & company findings were reviewed in detail."
    assert "<" not in first.content and ">" not in first.content and "evil" not in first.content
    assert first.url == "https://news.example/first"
    assert first.id == stable_id(first.url, "a_")
    assert (first.title, first.published_at, first.fetched_at) == ("First story", RSS_PUBLISHED, NOW)
    assert (first.content_kind, first.language, first.origin_type) == ("feed_summary", "en", "web")
    assert (first.source_id, first.source) == ("src-1", "Daily")
    assert second.source == "Daily"


def test_rss_source_falls_back_to_hostname():
    feed = rss_feed(rss_item("Story", "https://news.example/story"))
    result = fetch_with(feed_handler(feed), make_source("rss", "https://origin.example/feed.xml"))
    assert result.articles[0].source == "news.example"


def test_atom_happy_path_strips_html_and_uses_feed_language():
    feed = (
        '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="vi">'
        "<title>Daily</title>"
        "<entry><title>Atom story</title>"
        '<link rel="self" href="https://origin.example/feed.atom"/>'
        '<link rel="alternate" href="https://news.example/atom-story"/>'
        "<published>2026-12-14T07:00:00+07:00</published>"
        "<updated>2026-12-15T07:00:00Z</updated>"
        "<summary>&lt;p&gt;Atom &lt;b&gt;summary&lt;/b&gt; with enough detail for indexing here.&lt;/p&gt;</summary>"
        "</entry></feed>"
    ).encode()
    handler = feed_handler(feed, "application/atom+xml", path="/feed.atom")
    result = fetch_with(handler, make_source("rss", "https://origin.example/feed.atom"))
    assert result.warnings == []
    article = result.articles[0]
    assert article.title == "Atom story"
    assert article.url == "https://news.example/atom-story"
    assert article.content == "Atom summary with enough detail for indexing here."
    assert article.published_at == datetime(2026, 12, 15, 7, tzinfo=UTC)
    assert (article.content_kind, article.language, article.source_id) == ("feed_summary", "vi", "src-1")


@pytest.mark.parametrize(
    "payload",
    [
        (
            '<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY xxe "boom">]>'
            "<rss><channel><item><title>&xxe;</title></item></channel></rss>"
        ),
        '<!doctype rss><rss><channel><item><title>x</title></item></channel></rss>',
    ],
)
def test_doctype_or_entity_feeds_are_rejected_without_parsing(payload):
    result = fetch_with(
        feed_handler(payload.encode()), make_source("rss", "https://origin.example/feed.xml")
    )
    assert result.articles == []
    assert result.warnings == [{"code": "feed_rejected", "index": 0}]


def test_malformed_xml_is_feed_rejected():
    result = fetch_with(
        feed_handler(b"<rss><channel><item>"), make_source("rss", "https://origin.example/feed.xml")
    )
    assert result.articles == []
    assert result.warnings == [{"code": "feed_rejected", "index": 0}]


def test_naive_and_future_rss_dates_are_skipped():
    feed = rss_feed(
        rss_item("Naive", "https://news.example/naive", date="Tue, 15 Dec 2026 07:00:00 -0000")
        + rss_item("Future", "https://news.example/future", date="Thu, 17 Dec 2026 07:00:00 GMT")
        + rss_item("Valid", "https://news.example/valid")
    )
    result = fetch_with(feed_handler(feed), make_source("rss", "https://origin.example/feed.xml"))
    assert [article.title for article in result.articles] == ["Valid"]
    assert result.warnings == [{"code": "future_dated", "index": 1}]


def test_naive_atom_date_is_skipped():
    feed = (
        '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Naive</title>'
        '<link href="https://news.example/naive"/><updated>2026-12-15T07:00:00</updated>'
        f"<summary>{BODY}</summary></entry></feed>"
    ).encode()
    handler = feed_handler(feed, "application/atom+xml", path="/feed.atom")
    result = fetch_with(handler, make_source("rss", "https://origin.example/feed.atom"))
    assert result.articles == []
    assert result.warnings == []


def test_non_http_links_and_short_content_are_skipped():
    feed = rss_feed(
        rss_item("JS", "javascript:alert(1)")
        + rss_item("FTP", "ftp://news.example/story")
        + rss_item("Relative", "/story")
        + rss_item("Short", "https://news.example/short", "short")
        + rss_item("Valid", "https://news.example/valid")
    )
    result = fetch_with(feed_handler(feed), make_source("rss", "https://origin.example/feed.xml"))
    assert [article.title for article in result.articles] == ["Valid"]
    assert result.warnings == [{"code": "content_too_short", "index": 3}]


def test_arxiv_abstract_mapping():
    abstract = "We study retrieval evaluation for technical briefs and show measured gains over baselines."
    feed = (
        '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="vi">'
        "<entry><title>\n  Paper title\n</title>"
        '<link href="https://arxiv.org/abs/2601.00001"/>'
        '<link rel="related" type="application/pdf" href="https://arxiv.org/pdf/2601.00001"/>'
        "<published>2026-12-10T02:00:00Z</published><updated>2026-12-10T02:00:00Z</updated>"
        f"<summary>{abstract}</summary></entry></feed>"
    ).encode()

    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.url.path == "/api/query"
        assert request.url.params["search_query"] == "cat:cs.CL"
        assert request.headers["Host"] == "export.arxiv.org"
        return httpx.Response(200, content=feed, headers={"Content-Type": "application/atom+xml"})

    result = fetch_with(route, make_source("arxiv", "cs.CL", "arXiv CS"))
    assert result.warnings == []
    article = result.articles[0]
    assert (article.title, article.url) == ("Paper title", "https://arxiv.org/abs/2601.00001")
    assert article.content == abstract
    assert article.published_at == datetime(2026, 12, 10, 2, tzinfo=UTC)
    assert (article.content_kind, article.language, article.origin_type) == ("abstract", "en", "web")
    assert (article.source_id, article.source) == ("src-1", "arXiv CS")


def github_release(**overrides):
    release = {
        "name": "Release one",
        "tag_name": "v1.0.0",
        "html_url": "https://github.com/octo/hello/releases/tag/v1.0.0",
        "body": "# Notes\n\nFirst stable release ships the new crawler with tests.",
        "published_at": "2026-12-15T07:00:00Z",
        "draft": False,
        "prerelease": False,
    }
    return {**release, **overrides}


def github_handler(releases, readme=None):
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        assert request.headers["Host"] == "api.github.com"
        if request.url.path == "/repos/octo/hello/releases":
            assert request.url.params["per_page"] == "10"
            assert request.headers["Accept"] == "application/json"
            return httpx.Response(
                200, json=releases, headers={"Content-Type": "application/json; charset=utf-8"}
            )
        if request.url.path == "/repos/octo/hello/readme":
            assert request.headers["Accept"] == "application/vnd.github.raw"
            return httpx.Response(200, text=readme, headers={"Content-Type": "text/plain; charset=utf-8"})
        pytest.fail(f"unexpected path {request.url.path}")

    return route


def test_github_releases_skip_drafts_and_prereleases():
    releases = [
        github_release(name="Draft", draft=True),
        github_release(name="Beta", prerelease=True),
        github_release(name=None, tag_name="v1.0.0"),
        github_release(name="Second", html_url="https://github.com/octo/hello/releases/tag/v1.1.0"),
    ]
    result = fetch_with(
        github_handler(releases), make_source("github", "octo/hello", "Hello releases")
    )
    assert result.warnings == []
    assert [article.title for article in result.articles] == ["v1.0.0", "Second"]
    first = result.articles[0]
    assert first.content == "# Notes\nFirst stable release ships the new crawler with tests."
    assert first.published_at == RSS_PUBLISHED
    assert (first.content_kind, first.language, first.origin_type) == ("release_notes", None, "web")
    assert (first.source_id, first.source) == ("src-1", "Hello releases")
    assert first.id == stable_id(first.url, "a_")


def test_github_readme_fallback_when_no_releases():
    readme = "# Hello\n\nThis repository tracks retrieval experiments and release quality checks."
    result = fetch_with(github_handler([], readme), make_source("github", "octo/hello"))
    assert result.warnings == []
    assert len(result.articles) == 1
    article = result.articles[0]
    assert article.content_kind == "full_text"
    assert article.published_at == NOW
    assert article.url == "https://github.com/octo/hello"
    assert article.id == stable_id(article.url, "a_")
    assert "repository tracks retrieval experiments" in article.content


def test_conditional_fetch_304_returns_no_articles():
    def route(request):
        if request.url.path == "/robots.txt":
            assert "If-None-Match" not in request.headers
            return httpx.Response(404)
        assert request.headers["If-None-Match"] == '"old"'
        assert request.headers["If-Modified-Since"] == "Tue, 15 Dec 2026 00:00:00 GMT"
        return httpx.Response(
            304, headers={"ETag": '"new"', "Last-Modified": "Tue, 15 Dec 2026 00:00:00 GMT"}
        )

    result = fetch_with(
        route,
        make_source("rss", "https://origin.example/feed.xml"),
        etag='"old"',
        last_modified="Tue, 15 Dec 2026 00:00:00 GMT",
    )
    assert result.articles == []
    assert result.warnings == []
    assert result.not_modified is True
    assert result.etag == '"new"'


def test_web_source_reuses_web_normalizer_and_stamps_source():
    html = (
        '<html lang="en-US"><head><title>Web story</title>'
        '<meta property="article:published_time" content="2026-12-15T07:00:00Z"></head>'
        f"<body><article>{BODY}</article></body></html>"
    )

    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(
            200, text=html, headers={"Content-Type": "text/html", "ETag": '"v1"'}
        )

    result = fetch_with(
        route, make_source("web", "https://origin.example/story?utm_source=x", "My web source")
    )
    assert result.warnings == []
    assert result.etag == '"v1"'
    article = result.articles[0]
    assert article.url == "https://origin.example/story"
    assert (article.title, article.content, article.language) == ("Web story", BODY, "en")
    assert article.published_at == RSS_PUBLISHED
    assert (article.content_kind, article.origin_type, article.source_id) == (
        "full_text",
        "web",
        "src-1",
    )
    assert article.source == "My web source"


def test_fetch_failure_becomes_a_warning_and_keeps_validators():
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(500)

    result = fetch_with(
        route, make_source("rss", "https://origin.example/feed.xml"), etag='"kept"'
    )
    assert result.articles == []
    assert result.warnings == [{"code": "fetch_failed", "index": 0}]
    assert result.etag == '"kept"'
    assert result.not_modified is False


def test_at_most_fifty_articles_per_source():
    items = "".join(
        rss_item(f"Story {index}", f"https://news.example/story-{index}") for index in range(60)
    )
    result = fetch_with(
        feed_handler(rss_feed(items)), make_source("rss", "https://origin.example/feed.xml")
    )
    assert len(result.articles) == 50
    assert result.articles[0].url == "https://news.example/story-0"
    assert result.articles[-1].url == "https://news.example/story-49"
    assert result.warnings == []
