from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from test_storage_contract import OWNER_A, digest

from veribrief.services import metrics
from veribrief.storage import SQLiteRepository

PATH = "/api/dev/metrics/adlc"
NOW = datetime(2026, 12, 17, 9, tzinfo=UTC)


def test_adlc_is_hidden_even_when_query_is_invalid(client, tmp_path):
    response = client.get(PATH, params={"group_by": "invalid", "from": "invalid"})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    assert not (tmp_path / "veribrief.sqlite").exists()


def test_adlc_reads_dev_runs_and_feedback_without_leaking_other_owners(client, monkeypatch, tmp_path):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    database = tmp_path / "veribrief.sqlite"
    with SQLiteRepository(database) as repo:
        repo.save_run(digest("dev-run", created_at=NOW, pipeline_version="v2", workspace="dev", metrics={
            "supported_claims": 3, "contradicted_claims": 1, "duration_ms": 17,
        }))
        repo.add_feedback("dev-run", "claim", "incorrect", "private feedback note")
    with SQLiteRepository(database, owner_id=OWNER_A) as repo:
        repo.save_run(digest("private-run", created_at=NOW, pipeline_version="v2", workspace="dev"))
        repo.add_feedback("private-run", "claim", "correct")

    response = client.get(PATH, params={"group_by": "pipeline_version", "from": "2026-12-17", "to": "2026-12-18"})

    assert response.status_code == 200
    assert response.json() == {"series": [{
        "version": "v2", "runs": 1, "supported": 3, "contradicted": 1,
        "supported_ratio": 0.75, "contradicted_ratio": 0.25,
        "avg_latency_ms": 17, "p95_latency_ms": 17,
        "feedback_ratios": {"correct": 0.0, "incorrect": 1.0, "unsure": 0.0},
    }]}


@pytest.mark.parametrize("params", [{}, {"to": "2026-12-17T16:00:00+07:00"}])
def test_adlc_defaults_to_prompt_version_and_thirty_days_before_to(client, monkeypatch, tmp_path, params):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    monkeypatch.setattr(metrics, "utcnow", lambda: NOW)
    with SQLiteRepository(tmp_path / "veribrief.sqlite") as repo:
        repo.save_run(digest("included", created_at=NOW - timedelta(days=30), prompt_version="included", workspace="dev"))
        repo.save_run(digest("too-old", created_at=NOW - timedelta(days=30, microseconds=1), workspace="dev"))
        repo.save_run(digest("at-end", created_at=NOW, workspace="dev"))

    response = client.get(PATH, params=params)

    assert response.status_code == 200
    [group] = response.json()["series"]
    assert group["version"] == "included" and group["runs"] == 1


def test_adlc_empty_window_of_exactly_90_days(client, monkeypatch):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    response = client.get(PATH, params={"from": "2026-09-18", "to": "2026-12-17"})
    assert response.status_code == 200
    assert response.json() == {"series": []}


def test_adlc_utc_exception_is_listed_in_the_timestamp_convention():
    contract = (Path(__file__).resolve().parents[1] / "docs" / "API_CONTRACT.md").read_text(encoding="utf-8")
    rule = next(line for line in contract.splitlines() if line.startswith("| Timestamps |"))
    assert "ADLC" in rule and "§8.1" in rule


@pytest.mark.parametrize("params", [
    {"group_by": "mode"},
    {"from": "invalid"},
    {"to": ""},
    {"to": "0001-01-01"},
    {"from": "2026-12-18", "to": "2026-12-17"},
    {"from": "2026-12-17", "to": "2026-12-17"},
    {"from": "2026-09-17T23:59:59.999999Z", "to": "2026-12-17"},
])
def test_adlc_rejects_invalid_queries_before_opening_storage(client, monkeypatch, tmp_path, params):
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    response = client.get(PATH, params=params)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"
    assert not (tmp_path / "veribrief.sqlite").exists()
