import json
import logging
from contextlib import closing

import httpx
import pytest
from pydantic import BaseModel
from test_api import (
    BASE_WITH_TOKEN,
    FAKE_KEY,
    _saved_run_json,
    assert_error,
    assert_happy_stream,
    brief_payload,
    install_fakes,
    llm_success_handler,
    parse_sse,
    paste_payload,
    patch_public_dns,
)

from veribrief.core.config import server_llm_providers
from veribrief.rag.providers import ProviderError, ProviderSession

BRIEFS = "/api/briefs/stream"
HEALTH = "/api/health"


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
    assert_happy_stream(response, run_mode="byok")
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
