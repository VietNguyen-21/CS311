"""Validate declared lengths and bound wire and decoded response bodies."""

import zlib
from collections.abc import Callable, Iterable
from typing import Literal

_GZIP_WBITS = 16 + zlib.MAX_WBITS
_GZIP_SLICE = 4096


class BodyLimitError(ValueError):
    def __init__(self, reason: Literal["length", "size", "encoding"]) -> None:
        self.reason = reason
        super().__init__("Invalid or oversized response body")


def check_content_length(value: str | None, max_bytes: int) -> None:
    if value is None:
        return
    if not (value.isascii() and value.isdecimal()):
        raise BodyLimitError("length")
    # Compare decimal strings so long headers do not hit Python's integer conversion limit.
    digits = value.lstrip("0") or "0"
    limit = str(max_bytes)
    if max_bytes < 0 or (len(digits), digits) > (len(limit), limit):
        raise BodyLimitError("size")


def read_bounded(
    chunks: Iterable[bytes],
    *,
    encoding: str,
    max_bytes: int,
    on_chunk: Callable[[], object] | None = None,
) -> bytes:
    if encoding not in {"identity", "gzip"}:
        raise BodyLimitError("encoding")
    decoder = zlib.decompressobj(_GZIP_WBITS) if encoding == "gzip" else None
    wire_size = 0
    body = bytearray()
    for chunk in chunks:
        if on_chunk is not None:
            on_chunk()
        wire_size += len(chunk)
        if wire_size > max_bytes:
            raise BodyLimitError("size")
        if decoder is None:
            body.extend(chunk)
            continue
        for offset in range(0, len(chunk), _GZIP_SLICE):
            pending = chunk[offset : offset + _GZIP_SLICE]
            while pending:
                if decoder.eof:
                    decoder = zlib.decompressobj(_GZIP_WBITS)
                remaining = max_bytes - len(body)
                try:
                    # Bound temporary output too, even when the decoded budget is large.
                    decoded = decoder.decompress(pending, max_length=min(remaining + 1, _GZIP_SLICE))
                except zlib.error:
                    raise BodyLimitError("encoding") from None
                if len(decoded) > remaining:
                    raise BodyLimitError("size")
                body.extend(decoded)
                del decoded
                pending = decoder.unused_data if decoder.eof else decoder.unconsumed_tail
    if decoder is not None and not decoder.eof:
        raise BodyLimitError("encoding")
    return bytes(body)
