import time
from datetime import timedelta
from email.utils import format_datetime

import httpx
import pytest
from test_api import NOW, assert_error, brief_payload, install_fakes, parse_sse
from test_ingestion_sources import public_resolver, rss_feed, rss_item

from veribrief.ingestion.fetcher import SafeFetcher
from veribrief.services import BriefRequest, Workbench

RSS = {"kind": "rss", "locator": "https://news.example/feed.xml", "name": "Research News"}
ARXIV = {"kind": "arxiv", "locator": "cs.CL"}
GITHUB = {"kind": "github", "locator": "owner/repo"}
WEB = {"kind": "web", "locator": "https://news.example/article"}
BLOCKED = {"kind": "web", "locator": "http://169.254.169.254/metadata"}
RSS_URL = "https://news.example/grounding"
ARXIV_URL = "https://arxiv.org/abs/2612.00001"
GITHUB_URL = "https://github.com/owner/repo/releases/tag/v1"


def followed(*sources, **fields):
    return {"origin_type": "web", "sources": list(sources), **fields}


def mock_fetcher(handler, resolver=public_resolver):
    return lambda: SafeFetcher(transport=httpx.MockTransport(handler), resolver=resolver)


def source_response(request):
    if request.url.path == "/robots.txt":
        return httpx.Response(404)
    if request.url.path == "/feed.xml":
        return httpx.Response(200, content=rss_feed(rss_item(
            "Grounding benchmark", RSS_URL,
            "The RAG benchmark evaluates whether answers cite the original source documents.",
        )), headers={"Content-Type": "application/rss+xml"})
    if request.url.path == "/rss/cs.CL":
        return httpx.Response(200, text=f"""
            <feed xmlns="http://www.w3.org/2005/Atom"><entry>
              <title>RAG retrieval study</title><id>{ARXIV_URL}</id><published>{NOW.isoformat()}</published>
              <summary>Our RAG evaluation study measures retrieval recall on difficult queries.</summary>
            </entry></feed>
        """, headers={"Content-Type": "application/atom+xml"})
    if request.url.path == "/repos/owner/repo/releases":
        return httpx.Response(200, json=[{
            "name": "RAG verification tools", "html_url": GITHUB_URL, "published_at": NOW.isoformat(),
            "body": "The release adds a RAG evaluation tool that verifies evidence at the sentence level.",
        }])
    if request.url.path == "/article":
        return httpx.Response(200, text="The new RAG evaluator audits claims against their citations.")
    raise AssertionError(request.url.path)


def post_sources(client, *sources):
    response = client.post("/api/briefs/stream", json=brief_payload([followed(*sources)]))
    assert response.status_code == 200
    return parse_sse(response.text)


def test_followed_sources_keep_real_article_urls_and_do_not_store_articles(client, monkeypatch):
    factory = mock_fetcher(source_response)
    install_fakes(monkeypatch, fetcher_factory=factory)
    events = post_sources(client, RSS, ARXIV, GITHUB, WEB)
    result = dict(events)["result"]
    assert {s["url"]: s["origin_type"] for s in result["sources"]} == {
        url: "web" for url in (RSS_URL, ARXIV_URL, GITHUB_URL, WEB["locator"])
    }
    assert next(s for s in result["sources"] if s["url"] == RSS_URL)["source"] == "Research News"

    workbench = Workbench(fetcher_factory=factory, clock=lambda: NOW)
    request = BriefRequest.model_validate(brief_payload([followed(RSS, ARXIV, GITHUB)]))
    assert "result" in dict(parse_sse("".join(workbench.stream_brief(request, {}))))
    assert not workbench.repository.articles("live")


def test_followed_sources_keep_ten_newest_per_source(client, monkeypatch):
    selected = []
    select_articles = Workbench._select_articles

    def record_selection(self, run, supplied, stored_articles):
        selected.extend(article.url for article in supplied.values())
        return select_articles(self, run, supplied, stored_articles)

    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        items = "".join(
            rss_item(
                f"RAG study {i}", f"https://{request.headers['host']}/studies/{i}",
                f"RAG evaluation identified {i} affected citations at {request.headers['host']}.",
                format_datetime(NOW - timedelta(hours=60 - i)),
            ) for i in range(60)
        )
        return httpx.Response(200, content=rss_feed(items), headers={"Content-Type": "application/rss+xml"})

    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(route))
    monkeypatch.setattr(Workbench, "_select_articles", record_selection)
    events = post_sources(client, RSS, RSS | {"locator": "https://other.example/feed.xml"})
    assert dict(events)["run_started"]["input_articles"] == 20
    assert set(selected) == {
        f"https://{host}/studies/{i}" for host in ("news.example", "other.example") for i in range(50, 60)
    }


@pytest.mark.parametrize("entry", [
    followed(RSS | {"locator": "file:///feed.xml"}),
    followed(ARXIV | {"locator": "cs.CL&evil"}),
    followed(GITHUB | {"locator": "../repo"}),
    followed(WEB | {"locator": "/article"}),
    followed(RSS, urls=["https://news.example/article"]),
    followed(RSS, urls=None),
    followed(RSS, crawl="llm"),
    followed(),
    followed(*([RSS] * 11)),
    {"origin_type": "web"},
])
def test_invalid_followed_sources_fail_before_streaming(client, entry):
    response = client.post("/api/briefs/stream", json=brief_payload([entry]))
    assert_error(response, 422, "invalid_request")


@pytest.mark.parametrize("entry", [followed(RSS), {"origin_type": "web", "urls": [RSS_URL]}])
def test_web_input_round_trips_with_one_variant(entry):
    request = BriefRequest.model_validate(brief_payload([entry]))
    round_tripped = request.model_dump()
    assert set(round_tripped["inputs"][0]) == set(entry) | {"crawl", "respect_robots"}
    assert BriefRequest.model_validate(round_tripped) == request


@pytest.mark.parametrize("survivor", [True, False])
def test_followed_source_failures_warn_and_allow_remaining_sources(client, monkeypatch, survivor):
    def resolver(host):
        if host == "169.254.169.254":
            raise ValueError("blocked")
        return public_resolver(host)

    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(source_response, resolver))
    events = post_sources(client, BLOCKED, *([RSS] if survivor else []))
    assert any(
        kind == "warning" and (data["code"], data["stage"]) == ("fetch_blocked", "ingest")
        for kind, data in events
    )
    if survivor:
        assert dict(events)["result"]["sources"][0]["url"] == RSS_URL
    else:
        assert dict(events)["error"]["error"]["code"] == "no_articles"
        assert dict(events)["done"]["status"] == "failed"


def test_malformed_github_feed_does_not_abort_other_sources(client, monkeypatch):
    def route(request):
        if request.url.path == "/repos/owner/repo/releases":
            return httpx.Response(200, content="[" * 1500 + "]" * 1500,
                                  headers={"Content-Type": "application/json"})
        return source_response(request)

    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(route))
    events = post_sources(client, GITHUB, RSS)
    assert any(kind == "warning" and data["code"] == "feed_rejected" for kind, data in events)
    assert dict(events)["result"]["sources"][0]["url"] == RSS_URL


def _feed_route(feed, *, short_pages=()):
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if request.url.path in short_pages:
            return httpx.Response(200, text="<article>Still too short.</article>", headers={"Content-Type": "text/html"})
        assert request.url.path == "/feed.xml"
        return httpx.Response(
            200, content=feed, headers={"Content-Type": "application/rss+xml"}
        )

    return route


def test_source_short_item_skip_is_trace_only_when_source_yields_articles(client, monkeypatch):
    good = "".join(
        rss_item(
            f"RAG study {i}", f"https://news.example/studies/{i}",
            f"RAG evaluation study {i} measures whether answers cite the original source documents.",
        )
        for i in range(9)
    )
    feed = rss_feed(good + rss_item("Short", "https://news.example/short", "short"))
    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(_feed_route(feed, short_pages=("/short",))))
    events = post_sources(client, RSS)
    assert not [
        data for kind, data in events
        if kind == "warning" and data["code"] == "content_too_short"
    ]
    ingest = next(
        data for kind, data in events if kind == "node_finished" and data["node"] == "ingest"
    )
    assert "1 short item skipped" in ingest["message"]
    assert dict(events)["done"]["status"] == "completed"
    assert dict(events)["run_started"]["input_articles"] == 9


def test_source_short_items_warn_when_source_yields_nothing(client, monkeypatch):
    feed = rss_feed(
        rss_item("Short", "https://news.example/short", "short")
        + rss_item("Tiny", "https://news.example/tiny", "tiny")
    )
    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(_feed_route(feed, short_pages=("/short", "/tiny"))))
    events = post_sources(client, RSS)
    codes = [data["code"] for kind, data in events if kind == "warning"]
    assert codes.count("content_too_short") == 2
    assert dict(events)["error"]["error"]["code"] == "no_articles"


def test_web_urls_respect_robots_false_skips_the_robots_check(client, monkeypatch):
    def route(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /\n")
        assert request.url.path == "/article"
        return httpx.Response(
            200, text="The new RAG evaluator audits claims against their citations."
        )

    install_fakes(monkeypatch, fetcher_factory=mock_fetcher(route))
    entry = {
        "origin_type": "web",
        "urls": ["https://news.example/article"],
        "respect_robots": False,
    }
    response = client.post("/api/briefs/stream", json=brief_payload([entry]))
    assert response.status_code == 200
    events = parse_sse(response.text)
    assert not [
        data for kind, data in events
        if kind == "warning" and data["code"] == "robots_disallowed"
    ]
    assert dict(events)["done"]["status"] == "completed"


@pytest.mark.parametrize("stop", ["cancel", "deadline"])
def test_stop_between_followed_sources(monkeypatch, stop):
    requested = []

    def route(request):
        if request.url.path == "/feed.xml":
            requested.append(request.url.path)
            if stop == "cancel":
                stream.cancel()
            else:
                stream._bridge.deadline = time.monotonic() - 1
        elif request.url.path != "/robots.txt":
            requested.append(request.url.path)
        return source_response(request)

    workbench = Workbench(fetcher_factory=mock_fetcher(route), clock=lambda: NOW)
    request = BriefRequest.model_validate(brief_payload([followed(RSS, ARXIV)]))
    stream = workbench.stream_brief(request, {})
    list(stream)
    assert requested == ["/feed.xml"]
