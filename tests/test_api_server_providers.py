import json
import logging
import time
from contextlib import closing
from threading import Event
from threading import enumerate as active_threads

import httpx
import pytest
from pydantic import BaseModel
from test_api import (
    BASE_WITH_TOKEN,
    FAKE_KEY,
    NOW,
    _saved_run_json,
    assert_error,
    assert_happy_stream,
    assert_no_secrets,
    brief_payload,
    install_fakes,
    llm_success_handler,
    parse_sse,
    paste_payload,
    patch_public_dns,
)

from veribrief.core import net
from veribrief.core.config import server_llm_providers
from veribrief.rag.providers import ProviderError, ProviderSession
from veribrief.services import Workbench
from veribrief.services.dto import BriefRequest

BRIEFS = "/api/briefs/stream"
HEALTH = "/api/health"
GEMINI_HOST = "generativelanguage.googleapis.com"
GROQ_HOST = "api.groq.com"
OPENAI_HOST = "api.openai.com"


@pytest.fixture
def server_chain(monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "fixture-gemini-failover-key")
    monkeypatch.setenv("GROQ_API_KEY", "fixture-groq-failover-key")
    patch_public_dns(monkeypatch)
    _, providers = server_llm_providers()
    return providers["gemini"], providers["groq"]


def assert_provider_failure(response, kind):
    assert response.status_code == 200
    frames = parse_sse(response.text)
    assert [event for event, _ in frames[-2:]] == ["error", "done"]
    events = dict(frames)
    assert "result" not in events
    assert events["run_started"]["run_mode"] == "byok"
    assert events["done"]["status"] == "failed"
    error = events["error"]["error"]
    assert (error["code"], error["stage"], error["error_kind"]) == ("provider_error", "writer", kind)
    return events["done"]["run_id"]


@pytest.mark.parametrize(("status", "pauses"), [(503, [0.3]), (429, []), (401, []), (403, []), (404, [])])
def test_automatic_server_failover_reissues_writer_and_stays_on_groq(
    client, monkeypatch, server_chain, status, pauses,
):
    gemini, groq = server_chain
    waits, resolved, seen = [], [], []
    success = llm_success_handler([])

    def resolve(host):
        resolved.append(host)
        return ["93.184.216.34"]

    def handler(request):
        seen.append(request)
        if request.headers["host"] == GEMINI_HOST:
            return httpx.Response(status, headers={"Retry-After": "60"})
        return success(request)

    monkeypatch.setattr(net, "resolve_public_host", resolve)
    monkeypatch.setattr(net.RequestBudget, "pause", lambda _, delay: waits.append(delay))
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    events, result, _ = assert_happy_stream(client.post(BRIEFS, json=paste_payload()), run_mode="byok")

    gemini_attempts = 2 if status == 503 else 1
    assert waits == pauses
    assert resolved == [GEMINI_HOST] * gemini_attempts + [GROQ_HOST] * (len(seen) - gemini_attempts)
    assert len(seen) > gemini_attempts + 1
    first_fallback = json.loads(seen[gemini_attempts].content)
    assert first_fallback == json.loads(seen[0].content) | {"model": groq.llm_model}
    for index, request in enumerate(seen):
        credentials, host = (gemini, GEMINI_HOST) if index < gemini_attempts else (groq, GROQ_HOST)
        assert request.url.host == "93.184.216.34"
        assert request.url.path == httpx.URL(credentials.llm_base_url).path + "/chat/completions"
        assert request.headers["host"] == request.extensions["sni_hostname"] == host
        assert request.headers["authorization"] == f"Bearer {credentials.llm_api_key.get_secret_value()}"
        assert json.loads(request.content)["model"] == credentials.llm_model
    assert result["items"][0]["summary"]
    assert result["warnings"] == [] and "warning" not in dict(events)
    assert result["metrics"]["llm_failovers"] == 1
    assert result["metrics"]["api_calls"] == len(seen)
    saved = json.loads(_saved_run_json(result["run_id"]))
    assert (saved["llm_provider_host"], saved["llm_model"]) == (GROQ_HOST, groq.llm_model)


def test_automatic_failover_skips_primary_in_fallback_order(client, monkeypatch, server_chain):
    monkeypatch.setenv("OPENAI_API_KEY", FAKE_KEY)
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "openai")
    hosts = []
    success = llm_success_handler([])

    def handler(request):
        host = request.headers["host"]
        hosts.append(host)
        return success(request) if host == GROQ_HOST else httpx.Response(401)

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    _, result, _ = assert_happy_stream(client.post(BRIEFS, json=paste_payload()), run_mode="byok")
    assert hosts[:2] == [OPENAI_HOST, GEMINI_HOST]
    assert hosts[2:] and set(hosts[2:]) == {GROQ_HOST}
    assert result["metrics"]["llm_failovers"] == 2


def test_automatic_failover_uses_configured_provider_order(client, monkeypatch, server_chain):
    monkeypatch.setenv("OPENAI_API_KEY", FAKE_KEY)
    _, providers = server_llm_providers()
    ordered = {name: providers[name] for name in ("openai", "groq", "gemini")}
    monkeypatch.setattr("veribrief.services.workbench.server_llm_providers", lambda: ("gemini", ordered))
    hosts = []
    success = llm_success_handler([])

    def handler(request):
        host = request.headers["host"]
        hosts.append(host)
        return httpx.Response(401) if host == GEMINI_HOST else success(request)

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    assert_happy_stream(client.post(BRIEFS, json=paste_payload()), run_mode="byok")
    assert hosts[0] == GEMINI_HOST and set(hosts[1:]) == {OPENAI_HOST}


def test_failover_clears_cookies_on_shared_pinned_ip(client, monkeypatch, server_chain):
    gemini, groq = server_chain
    primary_key = gemini.llm_api_key.get_secret_value()
    fallback_key = groq.llm_api_key.get_secret_value()
    seen = []
    success = llm_success_handler([])

    def handler(request):
        seen.append(request)
        if request.headers["host"] == GEMINI_HOST:
            # HTTPX keys this host-only cookie by the pinned IP shared by both providers.
            return httpx.Response(401, headers={"Set-Cookie": f"session={primary_key}; Path=/; Secure"})
        return success(request)

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    assert_happy_stream(client.post(BRIEFS, json=paste_payload()), run_mode="byok")
    primary, *fallback_requests = seen
    assert primary.headers["host"] == GEMINI_HOST
    assert len(fallback_requests) >= 2
    for request in fallback_requests:
        assert request.url.host == primary.url.host == "93.184.216.34"
        assert request.headers["host"] == request.extensions["sni_hostname"] == GROQ_HOST
        assert request.headers["authorization"] == f"Bearer {fallback_key}"
        assert "cookie" not in request.headers


def test_timeout_persists_fallback_while_its_request_outlives_cleanup(server_chain):
    gemini, groq = server_chain
    entered, release = Event(), Event()
    seen = []
    success = llm_success_handler([])

    def handler(request):
        seen.append(request)
        if len(seen) == 1:
            return success(request)  # Drafted content must stay out of the cancelled snapshot.
        if request.headers["host"] == GEMINI_HOST:
            return httpx.Response(401)
        entered.set()
        release.wait(5)
        return success(request)

    timeout = 0.60
    workbench = Workbench(
        clock=lambda: NOW, deployed=True, run_timeout_s=timeout, keepalive_s=0.05,
        provider_transport=httpx.MockTransport(handler),
    )
    stream = workbench.stream_brief(BriefRequest.model_validate(paste_payload()), {})
    started = time.monotonic()
    first = next(stream)
    run_id = parse_sse(first)[0][1]["run_id"]
    worker = next(thread for thread in active_threads() if thread.name == f"veribrief-{run_id}")
    try:
        frames = parse_sse(first + "".join(stream))
        assert entered.is_set() and worker.is_alive()
        assert time.monotonic() - started < timeout + 1.5
        assert [request.headers["host"] for request in seen] == [GEMINI_HOST, GEMINI_HOST, GROQ_HOST]
        assert 0 < seen[-1].extensions["timeout"]["read"] <= timeout + 1e-6
        assert [kind for kind, _ in frames[-2:]] == ["error", "done"]
        events = dict(frames)
        assert events["error"]["error"]["code"] == "timeout" and "result" not in events
        assert events["done"]["status"] == "failed"
        saved = workbench.repository.get_run(run_id)
        assert saved is not None and saved.status == "cancelled"
        assert (saved.llm_provider_host, saved.llm_model) == (GROQ_HOST, groq.llm_model)
        assert saved.metrics["llm_failovers"] == 1
        assert not (saved.items or saved.usage or saved.decisions)
        assert_no_secrets(saved.model_dump_json(), (*gemini.llm_secrets, *groq.llm_secrets))
    finally:
        release.set()
        stream.close()
        worker.join(2)
    assert not worker.is_alive() and len(seen) == 3
    assert workbench.repository.get_run(run_id) == saved


def test_exhausted_server_chain_keeps_terminal_provider_error(client, monkeypatch, server_chain):
    _, groq = server_chain
    hosts, waits = [], []

    def handler(request):
        hosts.append(request.headers["host"])
        return httpx.Response(503, headers={"Retry-After": "2"})

    monkeypatch.setattr(net.RequestBudget, "pause", lambda _, delay: waits.append(delay))
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    run_id = assert_provider_failure(client.post(BRIEFS, json=paste_payload()), "http_error")
    assert hosts == [GEMINI_HOST] * 2 + [GROQ_HOST] * 3
    assert waits == [0.3, 2, 2]
    saved = json.loads(_saved_run_json(run_id))
    assert saved["mode"] == "live"
    assert all(not item["summary"] and not item["claims"] for item in saved["items"])
    assert saved["metrics"]["llm_failovers"] == 1
    assert (saved["llm_provider_host"], saved["llm_model"]) == (GROQ_HOST, groq.llm_model)


@pytest.mark.parametrize("echo_index", [None, 0, 1, 2, 3], ids=[
    "success", "primary-key", "fallback-key", "primary-url", "fallback-url",
])
def test_failover_redacts_both_providers_in_output_and_logs(client, monkeypatch, server_chain, caplog, echo_index):
    gemini, groq = server_chain
    monkeypatch.setenv("OPENAI_API_KEY", FAKE_KEY)
    secrets = (
        gemini.llm_api_key.get_secret_value(), groq.llm_api_key.get_secret_value(),
        gemini.llm_base_url, groq.llm_base_url,
    )
    confidential = " ".join(secrets)
    hosts = []
    success = llm_success_handler([])

    def handler(request):
        host = request.headers["host"]
        hosts.append(host)
        logger = logging.getLogger("httpcore.http11")
        for secret in secrets:
            logger.debug("upstream diagnostic %s", secret)
        if host == GEMINI_HOST:
            return httpx.Response(401, text=confidential)
        if echo_index is not None:
            return httpx.Response(200, json={"echo": secrets[echo_index]})
        return success(request)

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    payload = brief_payload(profile={"interests": ["RAG evaluation"], "description": confidential})
    with caplog.at_level(logging.DEBUG):
        response = client.post(BRIEFS, json=payload)
    if echo_index is not None:
        run_id = assert_provider_failure(response, "provider_error")
        assert hosts == [GEMINI_HOST, GROQ_HOST]
    else:
        _, result, _ = assert_happy_stream(response, run_mode="byok")
        assert result["profile"]["description"] == " ".join(["[REDACTED]"] * len(secrets))
        run_id = result["run_id"]
    for output in (response.text, _saved_run_json(run_id), caplog.text):
        assert_no_secrets(output, secrets)


@pytest.mark.parametrize(("scope", "host", "kind"), [
    ("byok", OPENAI_HOST, "http_error"),
    ("provider", GEMINI_HOST, "http_error"),
    ("model", GEMINI_HOST, "http_error"),
    ("schema_error", GEMINI_HOST, "schema_error"),
])
def test_failover_exclusions(client, monkeypatch, server_chain, scope, host, kind):
    hosts = []

    def handler(request):
        hosts.append(request.headers["host"])
        return httpx.Response(200, json={"choices": []}) if scope == "schema_error" else httpx.Response(401)

    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(handler))
    options = {"provider": {"provider": "gemini"}, "model": {"model": "fixture-model"}}.get(scope, {})
    headers = {"X-LLM-Api-Key": FAKE_KEY} if scope == "byok" else {}
    run_id = assert_provider_failure(client.post(BRIEFS, json=paste_payload(options=options), headers=headers), kind)
    assert hosts == [host]
    assert "llm_failovers" not in json.loads(_saved_run_json(run_id))["metrics"]


def test_explicit_local_default_does_not_call_configured_providers(client, monkeypatch, server_chain):
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "local")
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(lambda _: pytest.fail("Unexpected LLM call")))
    _, result, _ = assert_happy_stream(client.post(BRIEFS, json=paste_payload()))
    assert "llm_failovers" not in result["metrics"]


@pytest.mark.parametrize(
    ("keys", "default", "model"),
    [
        ((), "local", None),
        (("LLM",), "openai", "gpt-4.1-mini"),
        (("GROQ", "OPENAI"), "groq", "qwen/qwen3.8-27b"),
        (("OPENAI", "GROQ", "GEMINI"), "gemini", "gemini-3.5-flash-lite"),
    ],
)
def test_default_provider_order(client, monkeypatch, keys, default, model):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    for name in keys:
        monkeypatch.setenv(f"{name}_API_KEY", FAKE_KEY)
    assert client.get(HEALTH).json()["llm"] == {
        "default_provider": default,
        "default_model": model,
        "configured_providers": [name for name in ("gemini", "groq", "openai")
                                 if name.upper() in keys or (name == "openai" and "LLM" in keys)],
    }


@pytest.mark.parametrize("default", ["groq", BASE_WITH_TOKEN])
def test_unavailable_default_fails_before_streaming(client, monkeypatch, default):
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", default)
    monkeypatch.setenv("OPENAI_API_KEY", FAKE_KEY)
    error = assert_error(client.post(BRIEFS, json=paste_payload()), 400, "option_unavailable")
    assert error["message"] == "The server AI provider is not configured."
    assert client.get(HEALTH).json()["llm"] == {"server_ai": False}
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    response = client.get(HEALTH)
    assert response.json()["llm"] == {
        "default_provider": "groq" if default == "groq" else "unavailable",
        "default_model": None,
        "configured_providers": ["openai"],
    }
    assert BASE_WITH_TOKEN not in response.text and FAKE_KEY not in response.text


@pytest.mark.parametrize("options", [{"provider": "local"}, {"model": "fixture/model"}, {"provider": None}])
def test_user_cannot_override_server_provider(client, options):
    assert_error(client.post(BRIEFS, json=paste_payload(options=options)), 400, "option_not_allowed")


@pytest.mark.parametrize(
    ("provider", "host", "path", "model"),
    [
        ("gemini", "generativelanguage.googleapis.com", "/v1beta/openai", "gemini-3.5-flash-lite"),
        ("groq", "api.groq.com", "/openai/v1", "qwen/qwen3.8-27b"),
        ("openai", "llm.example", "/v1/tok_SECRET", "llama3:8b"),
    ],
)
def test_dev_provider_override_uses_provider_endpoint_and_model(client, monkeypatch, provider, host, path, model):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "local")
    monkeypatch.setenv(f"{provider.upper()}_API_KEY", FAKE_KEY)
    monkeypatch.setenv(f"{provider.upper()}_MODEL", "configured-model")
    if provider == "openai":
        monkeypatch.setenv("LLM_BASE_URL", BASE_WITH_TOKEN)
    seen = []
    patch_public_dns(monkeypatch)
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(llm_success_handler(seen)))

    response = client.post(BRIEFS, json=paste_payload(options={"provider": provider, "model": model}))
    _, result, _ = assert_happy_stream(response, run_mode="byok")
    assert seen and all(request.headers["host"] == host for request in seen)
    assert all(request.url.path == f"{path}/chat/completions" for request in seen)
    assert all(json.loads(request.content)["model"] == model for request in seen)
    assert all(request.headers["authorization"] == f"Bearer {FAKE_KEY}" for request in seen)
    run = json.loads(_saved_run_json(result["run_id"]))
    assert (run["llm_provider_host"], run["llm_model"]) == (host, model)


def test_user_runs_with_server_default_and_health_hides_provider_details(client, monkeypatch):
    alternate_key = "fixture-legacy-openai-key"
    monkeypatch.setenv("OPENAI_API_KEY", FAKE_KEY)
    monkeypatch.setenv("LLM_API_KEY", alternate_key)
    monkeypatch.setenv("OPENAI_MODEL", "server-model")
    monkeypatch.setenv("LLM_MODEL", "legacy-model")
    monkeypatch.setenv("LLM_BASE_URL", BASE_WITH_TOKEN)
    seen = []
    patch_public_dns(monkeypatch)
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(llm_success_handler(seen)))

    assert_happy_stream(client.post(BRIEFS, json=paste_payload()), run_mode="byok")
    assert seen and all(json.loads(request.content)["model"] == "server-model" for request in seen)
    assert all(request.headers["authorization"] == f"Bearer {FAKE_KEY}" for request in seen)
    response = client.get(HEALTH)
    assert response.json()["llm"] == {"server_ai": True}
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    dev_response = client.get(HEALTH)
    assert dev_response.json()["llm"] == {
        "default_provider": "openai", "default_model": "server-model", "configured_providers": ["openai"],
    }
    for secret in (FAKE_KEY, alternate_key, BASE_WITH_TOKEN, "tok_SECRET", "llm.example"):
        assert secret not in response.text and secret not in dev_response.text


def test_dev_model_override_uses_default_provider(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("GEMINI_API_KEY", FAKE_KEY)
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "groq")
    monkeypatch.setenv("GROQ_API_KEY", FAKE_KEY)
    seen = []
    patch_public_dns(monkeypatch)
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(llm_success_handler(seen)))
    response = client.post(BRIEFS, json=paste_payload(options={"model": "fixture-model"}))
    assert_happy_stream(response, run_mode="byok")
    assert seen and all(request.headers["host"] == "api.groq.com" for request in seen)
    assert all(json.loads(request.content)["model"] == "fixture-model" for request in seen)


@pytest.mark.parametrize(
    ("options", "status", "code"),
    [
        ({"provider": "groq"}, 400, "option_unavailable"),
        ({"provider": "local", "model": "fixture-model"}, 400, "invalid_request"),
        ({"model": "invalid model"}, 422, "invalid_request"),
        ({"model": "fixture-model\n"}, 422, "invalid_request"),
        ({"model": "https://fixture.invalid/path"}, 422, "invalid_request"),
        ({"model": "//fixture.invalid/path"}, 422, "invalid_request"),
    ],
)
def test_dev_provider_option_errors(client, monkeypatch, options, status, code):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    assert_error(client.post(BRIEFS, json=paste_payload(options=options)), status, code)


@pytest.mark.parametrize("model", ["https://fixture.invalid/path", "//fixture.invalid/path"])
def test_dev_health_omits_url_shaped_default_models(client, monkeypatch, model):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("GEMINI_API_KEY", FAKE_KEY)
    monkeypatch.setenv("GEMINI_MODEL", model)
    assert client.get(HEALTH).json()["llm"]["default_model"] is None


@pytest.mark.parametrize("options", [{"provider": "local"}, {"model": "fixture-model"}])
def test_byok_cannot_be_combined_with_server_provider_options(client, options):
    response = client.post(BRIEFS, json=paste_payload(options=options), headers={"X-LLM-Api-Key": FAKE_KEY})
    assert_error(response, 400, "invalid_request")


@pytest.mark.parametrize("model", [None, "https://fixture.invalid/path", "//fixture.invalid/path"])
def test_byok_header_bypasses_unavailable_server_default(client, monkeypatch, model):
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "groq")
    seen = []
    patch_public_dns(monkeypatch)
    install_fakes(monkeypatch, provider_transport=httpx.MockTransport(llm_success_handler(seen)))
    headers = {"X-LLM-Api-Key": FAKE_KEY}
    if model is not None:
        headers["X-LLM-Model"] = model
    response = client.post(BRIEFS, json=paste_payload(), headers=headers)
    assert_happy_stream(response, run_mode="byok", private=True)
    assert seen and all(request.headers["host"] == "api.openai.com" for request in seen)
    if model is not None:
        assert any(json.loads(request.content)["model"] == model for request in seen)


def test_server_provider_error_body_is_redacted(client, monkeypatch, caplog):
    class Output(BaseModel):
        summary: str

    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setenv("GEMINI_API_KEY", FAKE_KEY)
    patch_public_dns(monkeypatch)
    echoed = f"upstream response echoed {FAKE_KEY}"

    def handler(_):
        logging.getLogger("httpcore.http11").debug("receive_response_headers.complete value=%r", echoed)
        return httpx.Response(401, text=echoed)

    transport = httpx.MockTransport(handler)
    install_fakes(monkeypatch, provider_transport=transport)
    payload = brief_payload(profile={"interests": ["RAG evaluation"], "name": FAKE_KEY})
    with caplog.at_level(logging.DEBUG, logger="httpcore.http11"):
        response = client.post(BRIEFS, json=payload)
    assert response.status_code == 200
    events = dict(parse_sse(response.text))
    assert events["error"]["error"]["code"] == "provider_error"
    assert events["done"]["status"] == "failed"
    saved = _saved_run_json(events["done"]["run_id"])
    assert json.loads(saved)["profile"]["name"] == "[REDACTED]"

    _, providers = server_llm_providers()
    credentials = providers["gemini"]
    assert credentials.llm_model == credentials.llm_large_model
    assert credentials.llm_input_price is credentials.llm_output_price is None
    with closing(ProviderSession(credentials, transport)) as session:
        with pytest.raises(ProviderError) as exc:
            session.structured("test", "Return a summary", {}, Output)
    for output in (response.text, saved, caplog.text, str(exc.value), repr(credentials)):
        assert FAKE_KEY not in output and echoed not in output
