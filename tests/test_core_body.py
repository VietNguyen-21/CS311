import gzip

import pytest

from veribrief.core.body import BodyLimitError, check_content_length, read_bounded

CAP = 128
EXACT = b"a" * CAP
GZIP_EXACT = gzip.compress(EXACT)


@pytest.mark.parametrize(
    ("value", "reason"),
    [
        (None, None),
        ("0", None),
        (str(CAP), None),
        (str(CAP + 1), "size"),
        ("-1", "length"),
        ("+2", "length"),
        ("2_0", "length"),
        (" 2", "length"),
        ("", "length"),
        ("２", "length"),
        pytest.param("0" * 5000 + str(CAP), None, id="long-zero-padding"),
        pytest.param("9" * 5000, "size", id="long-oversize-length"),
    ],
)
def test_content_length(value, reason):
    if reason is None:
        check_content_length(value, CAP)
    else:
        with pytest.raises(BodyLimitError) as exc:
            check_content_length(value, CAP)
        assert exc.value.reason == reason


@pytest.mark.parametrize(
    ("encoding", "chunks", "expected"),
    [
        pytest.param("identity", [EXACT], EXACT, id="identity-exact-cap"),
        pytest.param("identity", [b"a", b"b"], b"ab", id="identity-one-byte-chunks"),
        pytest.param("gzip", [gzip.compress(b"ab")], b"ab", id="gzip-single-member"),
        pytest.param("gzip", [GZIP_EXACT], EXACT, id="gzip-exact-decoded-cap"),
        pytest.param("gzip", [bytes([byte]) for byte in GZIP_EXACT], EXACT, id="gzip-one-byte-chunks"),
        pytest.param("gzip", [gzip.compress(b"a") + gzip.compress(b"b")], b"ab", id="gzip-two-members"),
    ],
)
def test_read_bounded_accepts_body_and_checks_each_chunk(encoding, chunks, expected):
    seen = []
    body = read_bounded(iter(chunks), encoding=encoding, max_bytes=CAP, on_chunk=lambda: seen.append(1))
    assert body == expected
    assert len(seen) == len(chunks)


@pytest.mark.parametrize(
    ("encoding", "chunks", "reason"),
    [
        pytest.param("identity", [EXACT, b"b"], "size", id="identity-one-byte-overflow"),
        pytest.param("gzip", [gzip.compress(EXACT + b"b")], "size", id="gzip-decoded-overflow"),
        pytest.param("gzip", [GZIP_EXACT[:-1]], "encoding", id="gzip-no-eof"),
        pytest.param("gzip", [b"garbage"], "encoding", id="gzip-garbage"),
        pytest.param("gzip", [], "encoding", id="gzip-empty-wire"),
        pytest.param("deflate", [b"ab"], "encoding", id="unknown-encoding"),
    ],
)
def test_read_bounded_rejects_body(encoding, chunks, reason):
    with pytest.raises(BodyLimitError) as exc:
        read_bounded(iter(chunks), encoding=encoding, max_bytes=CAP)
    assert exc.value.reason == reason


def test_read_bounded_propagates_callback_error():
    def interrupt():
        raise TimeoutError("cancelled")

    def chunks():
        yield b"a"
        pytest.fail("The reader consumed a chunk after cancellation")

    with pytest.raises(TimeoutError, match="cancelled"):
        read_bounded(chunks(), encoding="identity", max_bytes=CAP, on_chunk=interrupt)
