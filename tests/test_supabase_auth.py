import json
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa

from veribrief.services.auth import SupabaseAuth
from veribrief.services.errors import WorkbenchError

PROJECT = "https://test-project.supabase.co"
ISSUER = PROJECT + "/auth/v1"
USER_ID = UUID("d9242a59-be21-4757-9216-cbacdaf05ba1")


@pytest.fixture(scope="module")
def signing_keys():
    keys = {
        "ES256": (jwt.algorithms.ECAlgorithm, ec.generate_private_key(ec.SECP256R1())),
        "RS256": (jwt.algorithms.RSAAlgorithm, rsa.generate_private_key(public_exponent=65537, key_size=2048)),
    }
    return {
        alg: (private, json.loads(handler.to_jwk(private.public_key())) | {"alg": alg, "kid": alg, "use": "sig"})
        for alg, (handler, private) in keys.items()
    }


@pytest.fixture
def auth_server(signing_keys):
    state = SimpleNamespace(keys=[value[1] for value in signing_keys.values()], requests=[], now=0.0, status=200)

    def jwks(request):
        assert request.url == ISSUER + "/.well-known/jwks.json"
        assert "authorization" not in request.headers
        state.requests.append(request)
        return httpx.Response(state.status, stream=httpx.ByteStream(json.dumps({"keys": state.keys}).encode()))

    state.auth = SupabaseAuth(ISSUER, transport=httpx.MockTransport(jwks), clock=lambda: state.now)
    return state


def claims(**updates):
    now = int(datetime.now(UTC).timestamp())
    return {"iss": ISSUER, "aud": "authenticated", "exp": now + 300, "sub": str(USER_ID)} | updates


def sign(signing_keys, alg="ES256", kid=None, **updates):
    return jwt.encode(claims(**updates), signing_keys[alg][0], algorithm=alg, headers={"kid": kid or alg})


@pytest.mark.parametrize("alg", ["ES256", "RS256"])
def test_verify_supabase_token_and_cache(signing_keys, auth_server, alg):
    token = sign(signing_keys, alg)
    identity = auth_server.auth.verify(token)
    assert identity.owner_id == USER_ID
    assert identity.claims["sub"] == str(USER_ID)
    assert auth_server.auth.verify(token).owner_id == USER_ID
    assert len(auth_server.requests) == 1
    auth_server.now = 599
    auth_server.auth.verify(token)
    assert len(auth_server.requests) == 1
    auth_server.now = 600
    auth_server.auth.verify(token)
    assert len(auth_server.requests) == 2


def test_unknown_kid_refetches_once_and_allows_rotation(signing_keys, auth_server):
    auth_server.auth.verify(sign(signing_keys))
    auth_server.keys = [signing_keys["RS256"][1] | {"kid": "rotated"}]
    assert auth_server.auth.verify(sign(signing_keys, "RS256", "rotated")).owner_id == USER_ID
    assert len(auth_server.requests) == 2
    with pytest.raises(WorkbenchError, match="Phiên đăng nhập"):
        auth_server.auth.verify(sign(signing_keys, "RS256", "missing"))
    assert len(auth_server.requests) == 3


@pytest.mark.parametrize(
    ("field", "value"),
    [("iss", "https://other.supabase.co/auth/v1"), ("aud", "anon"), ("sub", "not-a-uuid"),
     ("sub", USER_ID.hex), ("exp", 0), ("exp", None), ("exp", float("inf")), ("nbf", float("inf")),
     ("is_anonymous", True)],
)
def test_invalid_claims_are_denied(signing_keys, auth_server, field, value):
    with pytest.raises(WorkbenchError) as failure:
        auth_server.auth.verify(sign(signing_keys, **{field: value}))
    assert failure.value.code == "invalid_token"


def test_exp_and_nbf_allow_sixty_seconds_of_clock_skew(signing_keys, auth_server):
    now = int(datetime.now(UTC).timestamp())
    auth_server.auth.verify(sign(signing_keys, exp=now - 50))
    auth_server.auth.verify(sign(signing_keys, nbf=now + 50))
    for updates in ({"exp": now - 61}, {"nbf": now + 65}):
        with pytest.raises(WorkbenchError) as failure:
            auth_server.auth.verify(sign(signing_keys, **updates))
        assert failure.value.code == "invalid_token"


@pytest.mark.parametrize("alg", ["none", "HS256"])
def test_rejects_symmetric_and_unsigned_tokens_before_network(auth_server, alg):
    key = "" if alg == "none" else "local-fake-key-for-sha256-test-only"
    token = jwt.encode(claims(), key, algorithm=alg, headers={"kid": "ES256"})
    with pytest.raises(WorkbenchError) as failure:
        auth_server.auth.verify(token)
    assert failure.value.code == "invalid_token"
    assert not auth_server.requests


def test_wrong_signature_missing_kid_and_wrong_key_algorithm(signing_keys, auth_server):
    foreign_key = ec.generate_private_key(ec.SECP256R1())
    invalid = (
        jwt.encode(claims(), foreign_key, algorithm="ES256", headers={"kid": "ES256"}),
        jwt.encode(claims(), signing_keys["ES256"][0], algorithm="ES256"),
        sign(signing_keys, "ES256", "RS256"),
    )
    for token in invalid:
        with pytest.raises(WorkbenchError) as failure:
            auth_server.auth.verify(token)
        assert failure.value.code == "invalid_token"


def test_expired_cache_fails_closed_on_jwks_error(signing_keys, auth_server):
    token = sign(signing_keys)
    auth_server.auth.verify(token)
    auth_server.now = 600
    auth_server.status = 503
    with pytest.raises(WorkbenchError) as failure:
        auth_server.auth.verify(token)
    assert failure.value.code == "invalid_token"
