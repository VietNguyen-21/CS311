"""Runtime secrets stay out of persisted run metadata and exception messages."""

from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import find_dotenv, load_dotenv
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator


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

    @classmethod
    def from_env(cls) -> "Credentials":
        load_dotenv(find_dotenv(usecwd=True), override=False)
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


def data_directory(value: str | Path | None = None) -> Path:
    path = Path(value or os.environ.get("VERIBRIEF_DATA_DIR", "data")).resolve()
    path.mkdir(parents=True, exist_ok=True)
    return path
