"""Focused tests for P2-03 core upgrades: unicode tokens, public-host guard, typed fields."""

import ipaddress
import socket
import unicodedata
from datetime import UTC, datetime

import pytest

from veribrief.core.models import (
    Article,
    Claim,
    DigestItem,
    DigestRun,
    Evidence,
    Profile,
    RunOptions,
)
from veribrief.core.net import pin_request, resolve_public_host
from veribrief.core.text import sentences, tokens
from veribrief.storage import SQLiteRepository
from veribrief.storage._common import public_snapshot

NOW = datetime(2026, 10, 14, tzinfo=UTC)
CONTENT = "The team deployed 120 solar panels at a new microgrid site."


# ---------------------------------------------------------------- tokens


@pytest.mark.parametrize(
    ("sample", "expected"),
    [
        ("Trí tuệ nhân tạo", ["trí", "tuệ", "nhân", "tạo"]),
        ("Công nghệ and machine learning", ["công", "nghệ", "machine", "learning"]),
    ],
)
def test_tokens_preserve_vietnamese_in_both_unicode_forms(sample, expected):
    assert tokens(sample) == tokens(unicodedata.normalize("NFD", sample)) == expected


def test_tokens_keep_technical_tokens_intact():
    assert tokens("v1.2 gpt-4.1 c++ c# node.js utf-8") == [
        "v1.2",
        "gpt-4.1",
        "c++",
        "c#",
        "node.js",
        "utf-8",
    ]


def test_tokens_ascii_behaviour_unchanged():
    assert tokens("The Solar MICROGRID deployed 120 panels!") == [
        "solar",
        "microgrid",
        "deployed",
        "120",
        "panels",
    ]
    assert tokens("well-known hello_world") == ["well-known", "hello", "world"]
    assert tokens("A GPT-4.1 demo for Node.js and UTF-8.") == ["gpt-4.1", "demo", "node.js", "utf-8"]


def test_sentences_preserve_zero_based_source_boundaries():
    text = '  Phiên bản v1.2 chạy tốt. Đã ổn định.  Next release?  "Ready!"\n\n  Last   note. '
    assert sentences(text) == [
        "Phiên bản v1.2 chạy tốt. Đã ổn định.",
        "Next release?",
        '"Ready!"',
        "Last note.",
    ]


# ---------------------------------------------------------------- resolve_public_host


def _install_getaddrinfo(monkeypatch, addresses):
    def fake(host, port, *args, **kwargs):
        result = []
        for address in addresses:
            if ":" in address:
                family, sockaddr = socket.AF_INET6, (address, port or 443, 0, 0)
            else:
                family, sockaddr = socket.AF_INET, (address, port or 443)
            result.append((family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", sockaddr))
        return result

    monkeypatch.setattr(socket, "getaddrinfo", fake)


def test_resolve_public_host_returns_public_addresses(monkeypatch):
    _install_getaddrinfo(monkeypatch, ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"])
    assert resolve_public_host("example.org") == [
        ipaddress.ip_address("93.184.216.34"),
        ipaddress.ip_address("2606:2800:220:1:248:1893:25c8:1946"),
    ]


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.0.0.5",
        "172.16.0.5",
        "192.168.1.5",
        "169.254.1.1",
        "169.254.169.254",
        "224.0.0.1",
        "240.0.0.1",
        "0.0.0.0",
        "100.64.0.1",
        "::1",
        "fe80::1",
        "fd00::1",
        "ff02::1",
        "::",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:224.0.0.1",
    ],
)
def test_resolve_public_host_rejects_non_public_addresses(monkeypatch, address):
    _install_getaddrinfo(monkeypatch, [address])
    with pytest.raises(ValueError, match="^Host does not resolve to public addresses$"):
        resolve_public_host("example.org")


@pytest.mark.parametrize("addresses", [("8.8.8.8", "10.0.0.5"), ("10.0.0.5", "8.8.8.8")])
def test_resolve_public_host_rejects_when_any_address_is_non_public(monkeypatch, addresses):
    _install_getaddrinfo(monkeypatch, addresses)
    with pytest.raises(ValueError, match="^Host does not resolve to public addresses$"):
        resolve_public_host("example.org")


def test_resolve_public_host_failure_is_constant_without_host_echo(monkeypatch):
    def fake(host, port, *args, **kwargs):
        raise socket.gaierror("diagnostic leaking secret-host.example")

    monkeypatch.setattr(socket, "getaddrinfo", fake)
    with pytest.raises(ValueError) as error:
        resolve_public_host("secret-host.example")
    assert str(error.value) == "Host does not resolve to public addresses"
    assert "secret-host" not in str(error.value)


def test_pin_request_prefers_ipv4_when_both_families_resolve():
    resolver = lambda _host: [  # noqa: E731
        ipaddress.ip_address("2606:4700:4700::1111"), ipaddress.ip_address("8.8.8.8")
    ]
    pinned, authority, host = pin_request(
        "https://example.org/story", resolver, ascii_host="example.org"
    )
    assert pinned == "https://8.8.8.8/story"
    assert (authority, host) == ("example.org", "example.org")


def test_pin_request_ipv6_only_still_works():
    resolver = lambda _host: [ipaddress.ip_address("2606:4700:4700::1111")]  # noqa: E731
    pinned, authority, _ = pin_request("https://example.org/story", resolver, ascii_host="example.org")
    assert pinned == "https://[2606:4700:4700::1111]/story"
    assert authority == "example.org"


@pytest.mark.parametrize("address", ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::1"])
def test_pin_request_rejects_non_public_address(address):
    resolver = lambda _host: [address]  # noqa: E731
    with pytest.raises(ValueError, match="^Host does not resolve to public addresses$"):
        pin_request("https://example.org/story", resolver, ascii_host="example.org")


def test_resolve_public_host_rejects_empty_resolution(monkeypatch):
    _install_getaddrinfo(monkeypatch, [])
    with pytest.raises(ValueError):
        resolve_public_host("example.org")


# ---------------------------------------------------------------- typed Article persistence (SQL JSON fallback)


def test_sqlite_roundtrips_typed_article_fields(tmp_path):
    article = Article(
        id="a1",
        url="https://example.org/a1",
        title="Solar microgrid",
        source="Example News",
        published_at=NOW,
        fetched_at=NOW,
        content=CONTENT,
        is_pinned=True,
        source_id="feed-1",
        language="vi",
        metadata={"keep": "me"},
    )
    database = tmp_path / "typed.sqlite"
    with SQLiteRepository(database, clock=lambda: NOW) as repo:
        repo.upsert_articles([article])
        assert repo.articles("live") == [article]
    with SQLiteRepository(database, clock=lambda: NOW) as repo:
        assert repo.articles("live") == [article]


# ---------------------------------------------------------------- contradicted claims snapshot guard


def _run_with_contradicted_url(url):
    evidence = Evidence(article_id="a_example", sentence_id=0, quote=CONTENT, url=url)
    item = DigestItem(
        id="item",
        title="Solar microgrid",
        article_ids=["a_example"],
        url="veribrief://paste/a_example",
        source="Example News",
        published_at=NOW,
        content_kind="full_text",
        rank_score=1,
        ranking_reason="match",
        contradicted_claims=[
            Claim(id="claim", text=CONTENT, verdict="contradicted", evidence=[evidence])
        ],
    )
    return DigestRun(
        run_id="run1",
        created_at=NOW,
        profile=Profile(id="p1", name="Reader", interests=["solar"]),
        options=RunOptions(dataset="live"),
        status="completed",
        mode="live",
        backend="local",
        verification_backend="local",
        prompt_version="p1",
        pipeline_version="0.1.0",
        items=[item],
    )


def test_snapshot_guard_validates_contradicted_claim_urls():
    public_snapshot(_run_with_contradicted_url("veribrief://paste/a_example"))
    with pytest.raises(ValueError, match="URLs without userinfo"):
        public_snapshot(_run_with_contradicted_url("https://u:p@h/x"))
