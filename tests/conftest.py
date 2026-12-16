from pathlib import Path
from runpy import run_path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("VERIBRIEF_DATA_DIR", str(tmp_path))
    for name in ("DATABASE_URL", "VERIBRIEF_DEV_MODE", "LLM_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    entry = Path(__file__).resolve().parents[1] / "api" / "index.py"
    with TestClient(run_path(entry)["app"], raise_server_exceptions=False) as offline_client:
        yield offline_client
