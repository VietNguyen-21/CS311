import ast
import json
from importlib.metadata import version
from pathlib import Path
from runpy import run_path

import pytest
from fastapi.testclient import TestClient

API_ENTRY = Path(__file__).resolve().parents[1] / "api" / "index.py"


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("VERIBRIEF_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("VERIBRIEF_DEV_MODE", raising=False)
    return TestClient(run_path(API_ENTRY)["app"])


def test_health(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "version": version("veribrief"),
        "dev_mode": False,
        "modes": {"local": True, "byok": True, "llm_crawl": "byok_only"},
        "storage": {"backend": "memory", "status": "not_configured"},
        "db_configured": False,
    }


def test_local_paste_stream(client):
    response = client.post(
        "/api/briefs/stream",
        json={
            "profile": {"interests": ["RAG"]},
            "inputs": [{"origin_type": "paste", "text": "A new RAG evaluation measures citation accuracy."}],
        },
    )
    assert response.status_code == 200
    assert response.headers["content-type"].split(";")[0] == "text/event-stream"
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["connection"] == "keep-alive"
    assert response.headers["x-accel-buffering"] == "no"
    frames = [
        dict(line.split(": ", 1) for line in frame.splitlines())
        for frame in response.text.strip().split("\n\n")
    ]
    assert any(frame["event"] == "run_started" for frame in frames)
    assert frames[-1]["event"] == "done"
    assert json.loads(frames[-1]["data"])["status"] == "completed"


def test_stream_rejects_unsupported_media_type(client):
    response = client.post("/api/briefs/stream", content="hello", headers={"Content-Type": "text/plain"})
    assert response.status_code == 415
    assert response.json()["error"]["code"] == "unsupported_media_type"


def test_annotations_are_hidden_when_dev_mode_is_off(client):
    unknown = client.get("/api/unknown")
    assert unknown.status_code == 404
    for response in (client.get("/api/dev/annotations"), client.post("/api/dev/annotations", content="{")):
        assert response.status_code == 404
        assert response.json() == unknown.json()


def test_api_import_boundary():
    forbidden = {"rag", "ingestion", "storage"}
    for node in ast.walk(ast.parse(API_ENTRY.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            imports = [name.name for name in node.names]
        elif isinstance(node, ast.ImportFrom):
            imports = [f"{node.module}.{name.name}" for name in node.names]
        else:
            continue
        assert all(
            name.split(".", 2)[:2] != ["veribrief", layer]
            for name in imports
            for layer in forbidden
        )
