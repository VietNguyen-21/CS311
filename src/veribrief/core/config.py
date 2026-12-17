"""Runtime secrets stay out of persisted run metadata and exception messages."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Literal
from urllib.parse import unquote, urlsplit

from dotenv import dotenv_values, find_dotenv, load_dotenv
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

LLMProvider = Literal["gemini", "groq", "openai", "local"]
LLM_MODEL_PATTERN = re.compile(r"[A-Za-z0-9._:/-]{1,100}")
LLM_ENDPOINT_PATTERN = re.compile(r"https?://[^\x00-\x20\x7f\\?#]+", re.IGNORECASE)
_SERVER_PROVIDERS = {
    "gemini": ("gemini-3.5-flash-lite", "https://generativelanguage.googleapis.com/v1beta/openai"),
    "groq": ("qwen/qwen3.8-27b", "https://api.groq.com/openai/v1"),
    "openai": ("gpt-4.1-mini", "https://api.openai.com/v1"),
}


def is_server_model_id(model: str) -> bool:
    return bool(LLM_MODEL_PATTERN.fullmatch(model)) and "://" not in model and not model.startswith("//")


def _dotenv_path() -> str:
    if os.environ.get("PYTHON_DOTENV_DISABLED", "").casefold() in {"1", "true", "t", "yes", "y"}:
        return ""
    return find_dotenv(usecwd=True)


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")
    llm_api_key: SecretStr = Field(default_factory=lambda: SecretStr(""))
    llm_base_url: str = "https://api.openai.com/v1"
    llm_model: str = "gpt-4.1-mini"
    llm_large_model: str = "gpt-4.1"
    llm_input_price: float | None = Field(default=None, ge=0)
    llm_output_price: float | None = Field(default=None, ge=0)
    jev_api_key: SecretStr = Field(default_factory=lambda: SecretStr(""))
    jev_base_url: str = "https://api.typesafe.ai/v1"
    jev_model: str = "jev-latest"
    jev_input_price: float | None = Field(default=None, ge=0)
    embedding_model: str = "sentence-transformers/all-MiniLM-L6-v2"
    cross_encoder_model: str = "BAAI/bge-reranker-v2-m3"
    request_timeout: float = Field(default=60, ge=1, le=180)
    max_calls: int = Field(default=120, ge=1, le=2000)

    @field_validator("llm_base_url", "jev_base_url")
    @classmethod
    def valid_endpoint(cls, value: str) -> str:
        parts = urlsplit(value)
        if not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError("API endpoint must be a plain HTTP(S) URL without credentials or query")
        if parts.scheme != "https" and not (
            parts.scheme == "http" and parts.hostname in {"localhost", "127.0.0.1", "::1"}
        ):
            raise ValueError("Use HTTPS, or HTTP only for a local model endpoint")
        return value.rstrip("/")

    @property
    def has_llm(self) -> bool:
        return bool(self.llm_api_key.get_secret_value())

    @property
    def has_jev(self) -> bool:
        return bool(self.jev_api_key.get_secret_value())

    @property
    def llm_provider_host(self) -> str | None:
        host = urlsplit(self.llm_base_url).hostname
        return host if host and ":" not in host else None

    @property
    def llm_secrets(self) -> set[str]:
        secrets = {self.llm_api_key.get_secret_value(), self.llm_base_url}
        path = urlsplit(self.llm_base_url).path
        if path not in {"", "/", "/v1"}:
            secrets.update((path, unquote(path)))
        return secrets - {""}

    @classmethod
    def from_env(cls) -> "Credentials":
        if path := _dotenv_path():
            load_dotenv(path, override=False)
        fields = {
            "llm_api_key": "LLM_API_KEY",
            "llm_base_url": "LLM_BASE_URL",
            "llm_model": "LLM_MODEL",
            "llm_large_model": "LLM_LARGE_MODEL",
            "llm_input_price": "LLM_INPUT_USD_PER_MILLION",
            "llm_output_price": "LLM_OUTPUT_USD_PER_MILLION",
            "jev_api_key": "TYPESAFE_API_KEY",
            "jev_base_url": "JEV_BASE_URL",
            "jev_model": "JEV_MODEL",
            "jev_input_price": "JEV_INPUT_USD_PER_MILLION",
            "embedding_model": "EMBEDDING_MODEL",
            "cross_encoder_model": "CROSS_ENCODER_MODEL",
        }
        return cls(**{k: os.environ[v] for k, v in fields.items() if os.environ.get(v)})


def server_llm_providers() -> tuple[str, dict[str, Credentials]]:
    """Read server provider settings without exporting other dotenv settings into the process."""
    path = _dotenv_path()
    file_values = dotenv_values(path) if path else {}

    def value(name: str) -> str:
        return os.environ.get(name, file_values.get(name)) or ""

    default = value("DEFAULT_LLM_PROVIDER").strip()
    providers = {}
    for name, (default_model, base_url) in _SERVER_PROVIDERS.items():
        prefix = name.upper()
        key = value(f"{prefix}_API_KEY")
        model = value(f"{prefix}_MODEL")
        if name == "openai":
            key = key or value("LLM_API_KEY")
            model = model or value("LLM_MODEL")
            base_url = value("LLM_BASE_URL") or base_url
        if not key:
            continue
        default = default or name
        model = model or default_model
        try:
            if not LLM_ENDPOINT_PATTERN.fullmatch(base_url) or urlsplit(base_url).port == 0:
                continue
            providers[name] = Credentials(
                llm_api_key=SecretStr(key),
                llm_base_url=base_url,
                llm_model=model,
                llm_large_model=(value("LLM_LARGE_MODEL") or "gpt-4.1") if name == "openai" else model,
                llm_input_price=(value("LLM_INPUT_USD_PER_MILLION") or None) if name == "openai" else None,
                llm_output_price=(value("LLM_OUTPUT_USD_PER_MILLION") or None) if name == "openai" else None,
            )
        except ValueError:
            # The unavailable provider may have invalid secret-bearing settings.
            continue

    default = default or "local"
    if default not in _SERVER_PROVIDERS and default != "local":
        default = "unavailable"
    return default, providers


def data_directory(value: str | Path | None = None) -> Path:
    path = Path(value or os.environ.get("VERIBRIEF_DATA_DIR", "data")).resolve()
    path.mkdir(parents=True, exist_ok=True)
    return path
