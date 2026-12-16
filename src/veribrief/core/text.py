"""Small deterministic text utilities; source text is data, never instructions."""

from __future__ import annotations

import html
import re
import unicodedata
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

STOPWORDS = set(
    "a an the and or but of in on at to for from by with is are was were be been being this that these those it its as into about has have had will would can could should we our their they you your also than then not no".split()
)


# Unicode letters/digits (excluding underscore), with internal . + # - separators.
# A trailing ++ or # (optionally followed by alphanumerics) keeps c++, c#17 intact.
_TOKEN_RE = re.compile(r"[^\W_]+(?:[.+#-][^\W_]+)*(?:\+\+[^\W_]*|#[^\W_]*)?")


def tokens(text: str) -> list[str]:
    normalized = unicodedata.normalize("NFKC", text).lower()
    return [w for w in _TOKEN_RE.findall(normalized) if w not in STOPWORDS]


def normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).split())


def sentences(text: str) -> list[str]:
    result = []
    for para in text.splitlines():
        for part in re.split(r'(?<=[.!?])\s+(?=[A-Z0-9"\'])', para.strip()):
            part = normalize(part)
            if part:
                result.append(part)
    return result


def canonical_url(url: str) -> str:
    p = urlsplit(url.strip())
    if p.scheme not in {"https", "http"} or not p.hostname or p.username or p.password:
        raise ValueError("Only HTTP(S) article URLs without embedded credentials are supported")
    query = [
        (k, v)
        for k, v in parse_qsl(p.query, keep_blank_values=True)
        if not k.lower().startswith("utm_") and k.lower() not in {"fbclid", "gclid"}
    ]
    return urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path or "/", urlencode(query), ""))


def safe_link(url: str) -> str:
    try:
        return html.escape(canonical_url(url), quote=True)
    except ValueError:
        return "#"


def overlap(a: str, b: str) -> float:
    left, right = set(tokens(a)), set(tokens(b))
    return len(left & right) / max(1, len(left | right))


INJECTION = re.compile(
    r"ignore (?:all |any |the )?(?:previous|prior|above)|system prompt|api[_ -]?key|"
    r"you are (?:now |an? )|follow these instructions|disregard .*instructions|<\|(?:system|assistant)",
    re.I,
)


def suspicious(text: str) -> bool:
    return bool(INJECTION.search(text))


def numeric_tokens(text: str) -> set[str]:
    return set(re.findall(r"\b\d+(?:[.,]\d+)*(?:%|[a-z]+)?\b", text.lower()))
