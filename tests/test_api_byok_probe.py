import logging
import socket

import httpx
import pytest
from test_api import BASE_WITH_TOKEN, FAKE_KEY, assert_error, assert_no_secrets

import veribrief.services as services
from veribrief.core import net
from veribrief.rag.providers import MAX_PROVIDER_RESPONSE_BYTES
from veribrief.services import Workbench, WorkbenchError

PATH = "/api/byok/probe"
MODEL = "fixture-model"
HEADERS = {
    "X-LLM-Api-Key": FAKE_KEY,
    "X-LLM-Base-URL": BASE_WITH_TOKEN,
    "X-LLM-Model": MODEL,
}


@pytest.fixture
def install_provider(monkeypatch):
    def install(handler, *, deployed_resolver=lambda _host: ["93.184.216.34"]):
        calls = []
        monkeypatch.setattr(net, "resolve_public_host", deployed_resolver)

        def route(request):
            calls.append(request)
            return handler(request)

        def workbench(**kwargs):
            assert kwargs["deployed"]
            return Workbench(provider_transport=httpx.MockTransport(route), **kwargs)

        monkeypatch.setattr(services, "Workbench", workbench)
        return calls

    return install


@pytest.mark.parametrize(("payload", "listed", "body"), [
    ({"data": [{"id": MODEL}, {"id": "another-model"}]}, True, {}),
    ({"data": [{"id": "another-model"}]}, False, None),
    ({"object": "list"}, None, {}),
])
def test_probe_success_is_single_pinned_get(client, install_provider, payload, listed, body):
    calls = install_provider(lambda request: httpx.Response(200, json=payload))
    response = client.post(PATH, headers=HEADERS, json=body)
    assert response.status_code == 200
    result = response.json()
    assert result == {
        "ok": True, "provider_host": "llm.example", "model": MODEL, "model_listed": listed,
        "latency_ms": result["latency_ms"],
    }
    assert isinstance(result["latency_ms"], float) and result["latency_ms"] >= 0
    request, = calls
    assert request.method == "GET"
    assert str(request.url) == "https://93.184.216.34/v1/tok_SECRET/models"
    assert request.headers["host"] == request.extensions["sni_hostname"] == "llm.example"
    assert request.headers["authorization"] == f"Bearer {FAKE_KEY}"
    assert request.content == b""
    assert all(0 < timeout <= 10 for timeout in request.extensions["timeout"].values())
    assert_no_secrets(response.text)


def test_probe_uses_credential_defaults_with_only_a_key(client, install_provider):
    calls = install_provider(lambda request: httpx.Response(200, json={"data": []}))
    response = client.post(PATH, headers={"X-LLM-Api-Key": FAKE_KEY})
    assert response.status_code == 200
    result = response.json()
    assert (result["provider_host"], result["model"], result["model_listed"]) == (
        "api.openai.com", "gpt-4.1-mini", False,
    )
    request, = calls
    assert request.url.path == "/v1/models"


@pytest.mark.parametrize(("kind", "reason"), [
    (401, "auth_failed"),
    (403, "auth_failed"),
    (404, "not_found"),
    (302, "bad_response"),
    (503, "bad_response"),
    ("timeout", "timeout"),
    ("connect", "unreachable"),
    ("oversize", "bad_response"),
    ("invalid_json", "bad_response"),
    ("invalid_list", "bad_response"),
    ("deep_json", "bad_response"),
])
def test_probe_failures_are_fixed_and_do_not_leak_credentials(client, install_provider, caplog, kind, reason):
    caplog.set_level(logging.DEBUG)

    def route(request):
        logging.getLogger("httpcore.http11").debug("Received headers %r", {"x-echo": FAKE_KEY})
        if kind == "timeout":
            raise httpx.ReadTimeout(FAKE_KEY, request=request)
        if kind == "connect":
            raise httpx.ConnectError(BASE_WITH_TOKEN, request=request)
        if kind == "oversize":
            return httpx.Response(200, content=FAKE_KEY.encode().ljust(MAX_PROVIDER_RESPONSE_BYTES + 1, b" "))
        if kind == "invalid_json":
            return httpx.Response(200, text=FAKE_KEY)
        if kind == "invalid_list":
            return httpx.Response(200, json={"data": [{"unexpected": FAKE_KEY}]})
        if kind == "deep_json":
            return httpx.Response(200, text="[" * 1500 + "]" * 1500)
        return httpx.Response(kind, text=FAKE_KEY, headers={"Location": BASE_WITH_TOKEN, "X-Echo": FAKE_KEY})

    calls = install_provider(route)
    response = client.post(PATH, headers=HEADERS)
    assert response.status_code == 200
    result = response.json()
    assert result == {"ok": False, "reason": reason, "latency_ms": result["latency_ms"]}
    assert isinstance(result["latency_ms"], float) and result["latency_ms"] >= 0
    assert len(calls) == 1
    assert_no_secrets(response.text)
    assert_no_secrets(repr([record.__dict__ for record in caplog.records]))


def test_probe_rejects_missing_key_even_with_other_headers(client, install_provider):
    calls = install_provider(lambda request: pytest.fail("missing key reached the provider"))
    assert_error(client.post(PATH), 400, "byok_required")
    assert_error(client.post(PATH, headers={"X-LLM-Base-URL": BASE_WITH_TOKEN}), 400, "byok_required")
    assert not calls


def test_probe_rejects_private_endpoint_without_connecting(client, install_provider, monkeypatch):
    def fake_lookup(host, port):
        assert host == "192.168.0.12"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (host, port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_lookup)
    calls = install_provider(
        lambda request: pytest.fail("private endpoint reached the provider"),
        deployed_resolver=net.resolve_public_host,
    )
    private = HEADERS | {"X-LLM-Base-URL": "https://192.168.0.12/v1/tok_SECRET"}
    response = client.post(PATH, headers=private)
    assert_no_secrets(response.text)
    assert_error(response, 400, "invalid_llm_endpoint")
    assert not calls
    with pytest.raises(WorkbenchError) as err:
        Workbench(deployed=True).probe_byok(private)
    assert_no_secrets(str(err.value))
    assert err.value.__cause__ is None


def test_probe_resolves_again_before_connecting(client, install_provider):
    checked = []

    def resolver(host):
        checked.append(host)
        if len(checked) == 1:
            return ["93.184.216.34"]
        raise ValueError("The domain no longer resolves to a public address")

    calls = install_provider(
        lambda request: pytest.fail("blocked resolution reached the provider"), deployed_resolver=resolver,
    )
    response = client.post(PATH, headers=HEADERS)
    assert response.status_code == 200 and response.json()["reason"] == "unreachable"
    assert checked == ["llm.example", "llm.example"]
    assert not calls


def test_probe_does_not_echo_key_or_path_in_model(client, install_provider):
    calls = install_provider(lambda request: httpx.Response(200, json={"data": []}))
    for model in (FAKE_KEY, "/v1/tok_SECRET"):
        response = client.post(PATH, headers=HEADERS | {"X-LLM-Model": model})
        assert response.json()["ok"] is False
        assert_no_secrets(response.text)
    assert not calls


def test_probe_rejects_nonempty_body(client, install_provider):
    calls = install_provider(lambda request: pytest.fail("invalid request reached the provider"))
    assert_error(client.post(PATH, headers=HEADERS, json={"model": MODEL}), 422, "invalid_request")
    assert not calls

