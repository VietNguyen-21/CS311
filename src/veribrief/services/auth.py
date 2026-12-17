"""Verify Supabase access tokens against the configured project's public keys."""

import json
import os
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from threading import Lock
from time import monotonic
from typing import Any
from uuid import UUID

import httpx
import jwt

from veribrief.core.body import check_content_length, read_bounded

from .errors import WorkbenchError

_TOKEN = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
_ALGORITHMS = {"ES256": "EC", "RS256": "RSA"}
_KEY_TTL = 600
_MAX_JWKS_BYTES = 65_536


@dataclass(frozen=True, repr=False)
class AuthenticatedUser:
    owner_id: UUID
    claims: dict[str, Any]


def auth_issuer() -> str | None:
    # The issuer comes only from deployment configuration, never from the token.
    configured = os.environ.get("SUPABASE_URL", "").strip()
    try:
        url = httpx.URL(configured)
        if (
            url.scheme == "https" and url.host and not url.userinfo
            and url.raw_path == b"/" and not url.fragment
        ):
            return str(url.copy_with(path="/auth/v1"))
    except httpx.InvalidURL:
        pass
    return None


class SupabaseAuth:
    def __init__(
        self,
        issuer: str,
        *,
        transport: httpx.BaseTransport | None = None,
        clock: Callable[[], float] = monotonic,
    ):
        self._issuer = issuer
        self._transport = transport
        self._clock = clock
        self._lock = Lock()
        self._keys: dict[str, jwt.PyJWK] = {}
        self._expires = 0.0

    def verify(self, token: str) -> AuthenticatedUser:
        try:
            if len(token) > 16_384 or not _TOKEN.fullmatch(token):
                raise ValueError
            header = jwt.get_unverified_header(token)
            kid, alg = header.get("kid"), header.get("alg")
            if not isinstance(kid, str) or not kid or not isinstance(alg, str) or alg not in _ALGORITHMS:
                raise ValueError
            key = self._signing_key(kid)
            if key is None or key.algorithm_name != alg:
                raise ValueError
            claims = jwt.decode(
                token, key, algorithms=[alg], issuer=self._issuer, audience="authenticated", leeway=60,
                options={"require": ["iss", "aud", "exp", "sub"]},
            )
            owner = UUID(claims["sub"])
            if claims["sub"] != str(owner) or claims.get("is_anonymous") is True:
                raise ValueError
            if any(type(claims[name]) is not int for name in ("exp", "nbf", "iat") if name in claims):
                raise ValueError
            json.dumps(claims, allow_nan=False)
        except (jwt.PyJWTError, httpx.HTTPError, ValueError, TypeError, OverflowError, RecursionError):
            raise WorkbenchError("invalid_token") from None
        return AuthenticatedUser(owner, claims)

    def _signing_key(self, kid: str) -> jwt.PyJWK | None:
        with self._lock:
            if self._clock() >= self._expires or kid not in self._keys:
                self._keys = self._fetch_keys()
                self._expires = self._clock() + _KEY_TTL
            return self._keys.get(kid)

    def _fetch_keys(self) -> dict[str, jwt.PyJWK]:
        with httpx.Client(timeout=3.0, transport=self._transport, trust_env=False) as client:
            with client.stream("GET", self._issuer + "/.well-known/jwks.json") as response:
                response.raise_for_status()
                check_content_length(response.headers.get("content-length"), _MAX_JWKS_BYTES)
                body = read_bounded(
                    response.iter_raw(), encoding=response.headers.get("content-encoding", "identity").lower(),
                    max_bytes=_MAX_JWKS_BYTES,
                )
        doc = json.loads(body)
        if not isinstance(doc, dict) or not isinstance(doc.get("keys"), list):
            raise ValueError
        return _parse_keys(doc["keys"])


def _parse_keys(entries: list) -> dict[str, jwt.PyJWK]:
    keys = {}
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("use", "sig") != "sig":
            continue
        kid, alg = entry.get("kid"), entry.get("alg")
        if (
            not isinstance(kid, str) or not kid or not isinstance(alg, str) or alg not in _ALGORITHMS
            or entry.get("kty") != _ALGORITHMS[alg]
            or (alg == "ES256" and entry.get("crv") != "P-256") or "d" in entry
        ):
            continue
        if kid in keys:
            raise ValueError
        keys[kid] = jwt.PyJWK.from_dict(entry, algorithm=alg)
    return keys


@lru_cache(maxsize=1)
def _verifier_for(issuer: str) -> SupabaseAuth:
    return SupabaseAuth(issuer)


def authenticate(headers: Sequence[str]) -> AuthenticatedUser | None:
    if not headers:
        return None
    scheme, _, token = headers[0].partition(" ")
    issuer = auth_issuer()
    if len(headers) != 1 or scheme.lower() != "bearer" or issuer is None:
        raise WorkbenchError("invalid_token")
    return _verifier_for(issuer).verify(token.strip(" "))
