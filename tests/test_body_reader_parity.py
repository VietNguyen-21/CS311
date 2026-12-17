import gzip
from contextlib import closing
from ipaddress import ip_address

import httpx
import pytest

from veribrief.core.config import Credentials
from veribrief.ingestion.fetcher import FetchError, SafeFetcher
from veribrief.rag import providers
from veribrief.rag.providers import ProviderError, ProviderSession

CAP = 128
EXACT = b"a" * CAP
OVERFLOW = EXACT + b"b"
URL = "https://example.com/body"


class ChunkStream(httpx.SyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    def __iter__(self):
        yield from self.chunks

    def close(self):
        self.closed = True


@pytest.mark.parametrize("adapter", ["fetcher", "provider"])
@pytest.mark.parametrize(
    ("encoding", "length", "chunks", "expected", "error"),
    [
        pytest.param("identity", "-1", [b"{}"], None, "length", id="negative-length"),
        pytest.param("identity", "+2", [b"{}"], None, "length", id="signed-length"),
        pytest.param("identity", "2_0", [b"{}"], None, "length", id="underscored-length"),
        pytest.param("identity", " 2", [b"{}"], None, "length", id="whitespace-length"),
        pytest.param("identity", None, [b"{", b"}"], b"{}", None, id="one-byte-chunks"),
        pytest.param(
            "gzip", None, [bytes([byte]) for byte in gzip.compress(b"{}")], b"{}", None,
            id="one-byte-gzip-chunks",
        ),
        pytest.param(
            "gzip", None, [gzip.compress(b"{") + gzip.compress(b"}")], b"{}", None,
            id="concatenated-gzip",
        ),
        pytest.param("identity", str(CAP), [EXACT], EXACT, None, id="exact-wire-cap"),
        pytest.param("gzip", None, [gzip.compress(EXACT)], EXACT, None, id="exact-decoded-cap"),
        pytest.param("identity", None, [EXACT, b"b"], None, "size", id="wire-overflow"),
        pytest.param(
            "gzip", None, [gzip.compress(EXACT, compresslevel=0)], None, "size", id="gzip-wire-overflow"
        ),
        pytest.param("gzip", None, [gzip.compress(OVERFLOW)], None, "size", id="decoded-overflow"),
        pytest.param("gzip", None, [gzip.compress(b"{}")[:-1]], None, "encoding", id="truncated-gzip"),
    ],
)
def test_streamed_body_reader_parity(monkeypatch, adapter, encoding, length, chunks, expected, error):
    stream = ChunkStream(chunks)
    headers = {"Content-Type": "text/plain", "Content-Encoding": encoding}
    if length is not None:
        headers["Content-Length"] = length

    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, headers=headers, stream=stream)

    transport = httpx.MockTransport(handler)

    def read():
        if adapter == "fetcher":
            with SafeFetcher(
                transport=transport, resolver=lambda _: [ip_address("8.8.8.8")], max_bytes=CAP
            ) as fetcher:
                return fetcher.fetch(URL).content
        monkeypatch.setattr(providers, "MAX_PROVIDER_RESPONSE_BYTES", CAP)
        with closing(ProviderSession(Credentials(), transport)) as provider:
            _, body, _ = provider._request(URL, "test-key", {})
            return body

    if error is None:
        assert read() == expected
    elif adapter == "fetcher":
        with pytest.raises(FetchError) as exc:
            read()
        assert exc.value.code == "fetch_failed"
    else:
        with pytest.raises(ProviderError) as exc:
            read()
        assert str(exc.value) == {
            "length": "API response had invalid content length",
            "size": "API response exceeded the size limit",
            "encoding": "API response had invalid content encoding",
        }[error]
    assert stream.closed
