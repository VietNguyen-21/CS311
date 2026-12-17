from pathlib import Path
from runpy import run_path

import pytest
from fastapi.testclient import TestClient

from veribrief.core import config


@pytest.fixture(autouse=True)
def isolate_provider_env(monkeypatch):
    monkeypatch.setattr(config, "find_dotenv", lambda **_: "")
    monkeypatch.setenv("DEFAULT_LLM_PROVIDER", "")
    for provider in ("GEMINI", "GROQ", "OPENAI", "LLM"):
        for field in ("API_KEY", "MODEL"):
            monkeypatch.setenv(f"{provider}_{field}", "")
    for name in ("LLM_BASE_URL", "LLM_LARGE_MODEL", "LLM_INPUT_USD_PER_MILLION", "LLM_OUTPUT_USD_PER_MILLION"):
        monkeypatch.setenv(name, "")


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("VERIBRIEF_DATA_DIR", str(tmp_path))
    for name in ("DATABASE_URL", "SUPABASE_URL", "VERIBRIEF_DEV_MODE"):
        monkeypatch.delenv(name, raising=False)
    entry = Path(__file__).resolve().parents[1] / "api" / "index.py"
    with TestClient(run_path(entry)["app"], raise_server_exceptions=False) as offline_client:
        yield offline_client
