from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Barrier
from uuid import UUID

import psycopg
import pytest
from test_api import NOW, assert_error, assert_happy_stream, brief_payload, install_fakes, parse_sse
from test_supabase_auth import ISSUER, PROJECT, USER_ID, sign
from test_supabase_auth import auth_server as auth_server
from test_supabase_auth import signing_keys as signing_keys

from veribrief.core.models import Source
from veribrief.services import auth, runtime
from veribrief.storage.memory import MemoryRepository
from veribrief.storage.sqlite import SQLiteRepository

OTHER_USER = UUID("646eb4d0-5cef-4f0e-8936-db3af86106cc")
PROFILE = {"id": "same-id", "name": "Hồ sơ RAG", "interests": ["RAG evaluation"]}
SOURCE = {"kind": "rss", "locator": "https://example.org/feed", "name": "Nguồn cá nhân"}


@pytest.fixture
def accounts(client, monkeypatch, tmp_path, auth_server, signing_keys):
    monkeypatch.setenv("SUPABASE_URL", PROJECT + "/")
    monkeypatch.setenv("DATABASE_URL", "fake-dsn")
    monkeypatch.setattr(auth, "_verifier_for", lambda issuer: auth_server.auth if issuer == ISSUER else None)
    install_fakes(monkeypatch)
    database = tmp_path / "accounts.sqlite"
    with SQLiteRepository(database) as repo:
        repo.upsert_source(Source(id=str(OTHER_USER), kind="arxiv", locator="cs.CL"))

    @contextmanager
    def connect(dsn, *, scope, clock=None, owner_id=None, jwt_claims=None):
        assert dsn == "fake-dsn"
        if scope == "user":
            assert jwt_claims["sub"] == str(owner_id)
            assert jwt_claims["iss"] == ISSUER
        else:
            assert scope == "reader"
            assert owner_id is None and jwt_claims is None
        if scope == "reader" and clock is not None:
            assert clock() == NOW
        with SQLiteRepository(database, owner_id=owner_id) as repo:
            yield repo

    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", connect)
    headers = [
        {"Authorization": f"Bearer {sign(signing_keys, sub=str(owner))}"} for owner in (USER_ID, OTHER_USER)
    ]
    return database, *headers


def test_health_shows_auth_flag_without_config_details(client, accounts):
    health = client.get("/api/health").json()
    assert health["auth"] == {"enabled": True}
    assert PROJECT not in str(health)


def test_bearer_paste_stream_is_private(client, accounts):
    _, user, _ = accounts
    assert_happy_stream(client.post("/api/briefs/stream", headers=user, json=brief_payload()), private=True)


def test_account_and_stream_auth_errors(client, accounts, caplog):
    _, valid, _ = accounts
    assert_error(client.get("/api/me/profile"), 401, "unauthorized")
    for headers in (
        {"Authorization": "Basic fake-private-token"},
        {"Authorization": "Bearer fake-private-token"},
        [*valid.items(), *valid.items()],
    ):
        for response in (
            client.get("/api/me/profile", headers=headers),
            client.post("/api/briefs/stream", headers=headers, json=brief_payload()),
        ):
            assert_error(response, 401, "invalid_token")
            assert "fake-private-token" not in response.text
    assert "fake-private-token" not in caplog.text


def test_profiles_and_sources_are_isolated_by_verified_subject(client, accounts):
    _, alice, bob = accounts
    empty_profiles = client.get("/api/me/profile", headers=alice)
    assert empty_profiles.json() == []
    assert empty_profiles.headers["cache-control"] == "no-store"
    assert client.put("/api/me/profile", headers=alice, json=PROFILE).json()["name"] == PROFILE["name"]
    assert client.get("/api/me/profile", headers=bob).json() == []
    assert client.put("/api/me/profile", headers=bob, json=PROFILE | {"name": "Hồ sơ khác"}).status_code == 200
    assert client.get("/api/me/profile", headers=alice).json()[0]["name"] == PROFILE["name"]
    assert_error(client.put("/api/me/profile", headers=alice, json=PROFILE | {"owner_id": str(OTHER_USER)}),
                 422, "invalid_request")

    created = client.post("/api/me/sources", headers=alice, json=SOURCE)
    assert created.status_code == 201
    source = created.json()
    assert source["shared"] is False
    assert client.get("/api/me/sources", headers=bob).json() == []
    other = client.post("/api/me/sources", headers=bob, json=SOURCE).json()
    assert other["id"] != source["id"]
    assert_error(client.delete(f"/api/me/sources/{source['id']}", headers=bob), 404, "not_found")
    assert_error(client.delete(f"/api/me/sources/{OTHER_USER}", headers=alice), 404, "not_found")
    assert_error(client.post("/api/me/sources", headers=bob, json=SOURCE | {"id": source["id"]}),
                 422, "invalid_request")
    updated = client.post("/api/me/sources", headers=alice, json=SOURCE | {"enabled": False}).json()
    assert updated["id"] == source["id"] and updated["enabled"] is False
    assert client.get("/api/me/sources", headers=bob).json() == [other]
    assert client.delete(f"/api/me/sources/{source['id']}", headers=alice).status_code == 204


@pytest.mark.parametrize("backend", ["memory", "sqlite"])
@pytest.mark.parametrize("second", [5, 6], ids=["activate", "create"])
def test_account_source_limit_under_concurrent_writes(client, accounts, monkeypatch, backend, second):
    _, alice, _ = accounts
    if backend == "memory":
        memory = MemoryRepository(owner_id=USER_ID)

        @contextmanager
        def connect(_dsn, **_options):
            yield memory

        monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", connect)

    def save(i, enabled=True):
        return client.post("/api/me/sources", headers=alice, json={
            **SOURCE, "locator": f"https://example.org/feed/{i}", "enabled": enabled,
        })

    for i in range(6):
        assert save(i, i < 4).status_code == 201

    barrier = Barrier(2, timeout=5)

    def activate(i):
        barrier.wait()
        return save(i)

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(activate, (4, second)))
    accepted, rejected = sorted(responses, key=lambda response: response.status_code)
    assert accepted.status_code == 201
    assert_error(rejected, 409, "source_limit_reached")
    listed = client.get("/api/me/sources", headers=alice).json()
    assert sum(row["enabled"] for row in listed) == 5
    assert save(int(accepted.json()["locator"].split("/")[-1])).status_code == 201

    preset = client.post("/api/me/sources", headers=alice, json={
        "kind": "arxiv", "locator": "cs.CL", "enabled": False,
    }).json()
    assert save(7).status_code == 201
    # Deleting this override would turn the default back on.
    assert_error(client.delete(f"/api/me/sources/{preset['id']}", headers=alice), 409, "source_limit_reached")
    assert save(7, False).status_code == 201
    assert client.delete(f"/api/me/sources/{preset['id']}", headers=alice).status_code == 204


def test_authenticated_runs_persist_and_paginate_without_exposing_other_tenants(client, accounts):
    database, alice, bob = accounts
    run_ids = []
    for headers in (alice, alice, bob, {}):
        stream = client.post("/api/briefs/stream", json=brief_payload(), headers=headers)
        assert stream.status_code == 200
        frames = dict(parse_sse(stream.text))
        assert frames["done"]["status"] == "completed"
        run_ids.append(frames["result"]["run_id"])
    first, second, bob_run, public_run = run_ids
    page = client.get("/api/me/runs", headers=alice, params={"limit": 1}).json()
    assert [item["run_id"] for item in page["items"]] == [max(first, second)]
    cursor = page["next_cursor"]
    page = client.get("/api/me/runs", headers=alice, params={"limit": 1, "cursor": cursor}).json()
    assert [item["run_id"] for item in page["items"]] == [min(first, second)]
    assert page["next_cursor"] is None
    assert_error(client.get("/api/me/runs", headers=alice, params={"cursor": "corrupt"}), 422, "invalid_request")
    assert [item["run_id"] for item in client.get("/api/me/runs", headers=bob).json()["items"]] == [bob_run]
    for inaccessible_run in (bob_run, public_run):
        assert_error(client.get(f"/api/me/runs/{inaccessible_run}", headers=alice), 404, "not_found")
    detail = client.get(f"/api/me/runs/{first}", headers=alice).json()
    assert detail["run_id"] == first and detail["status"] == "completed"
    assert all(source["source_expired"] and source["source_sentences"] == [] for source in detail["sources"])
    assert alice["Authorization"] not in str(detail)

    with SQLiteRepository(database) as reader:
        assert reader.list_runs(10) == []
    with SQLiteRepository(database, owner_id=OTHER_USER) as bob_repo:
        bob_repo.add_feedback(bob_run, "claim", "correct")
    with SQLiteRepository(database, owner_id=USER_ID) as alice_repo:
        assert alice_repo.list_feedback(bob_run) == []
        with pytest.raises(ValueError, match="existing run"):
            alice_repo.add_feedback(bob_run, "claim", "correct")
        with pytest.raises(ValueError, match="Run IDs"):
            alice_repo.save_run(alice_repo.get_run(first).model_copy(update={"run_id": bob_run}))


def test_account_storage_failure_is_sanitized(client, accounts, monkeypatch):
    _, headers, _ = accounts

    @contextmanager
    def connect(*_args, **_kwargs):
        raise psycopg.OperationalError("private diagnostic")
        yield

    monkeypatch.setattr(runtime.SupabasePostgresRepository, "connect", connect)
    response = client.get("/api/me/profile", headers=headers)
    assert_error(response, 503, "storage_unavailable")
    assert "private diagnostic" not in response.text


def test_user_history_excludes_dev_runs_even_after_dev_mode_is_disabled(client, accounts, monkeypatch):
    _, alice, _ = accounts
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    dev_runs = []
    for payload in (brief_payload() | {"workspace": "dev"}, brief_payload(options={"verify": False})):
        response = client.post("/api/briefs/stream", headers=alice, json=payload)
        assert response.status_code == 200
        dev_runs.append(dict(parse_sse(response.text))["result"]["run_id"])
    user_run = client.post("/api/briefs/stream", headers=alice, json=brief_payload())
    user_id = dict(parse_sse(user_run.text))["result"]["run_id"]
    for dev_mode in ("true", "false"):
        monkeypatch.setenv("VERIBRIEF_DEV_MODE", dev_mode)
        history = client.get("/api/me/runs", headers=alice, params={"limit": 1}).json()
        assert [item["run_id"] for item in history["items"]] == [user_id]
        assert history["next_cursor"] is None
        for run_id in dev_runs:
            assert_error(client.get(f"/api/me/runs/{run_id}", headers=alice), 404, "not_found")
    detail = client.get(f"/api/me/runs/{user_id}", headers=alice).json()
    assert detail["workspace"] == "user" and detail["verified"] is True


@pytest.mark.parametrize("database_configured", [True, False])
def test_dev_run_annotations_and_adlc_share_the_run_store(client, accounts, monkeypatch, database_configured):
    _, alice, bob = accounts
    monkeypatch.setenv("VERIBRIEF_DEV_MODE", "true")
    if not database_configured:
        monkeypatch.delenv("DATABASE_URL")
    headers = alice if database_configured else {}
    payload = brief_payload(options={"verify": False}) | {"workspace": "dev"}
    stream = client.post("/api/briefs/stream", headers=headers, json=payload)
    result = dict(parse_sse(stream.text))["result"]
    run_id = result["run_id"]
    claim_id = result["items"][0]["claims"][0]["id"]

    route = "/api/dev/annotations"
    assert client.get(route, headers=headers, params={"run_id": run_id}).json() == []
    saved = client.post(route, headers=headers, json={"run_id": run_id, "claim_id": claim_id, "label": "correct"})
    assert saved.status_code == 201
    [feedback] = client.get(route, headers=headers, params={"run_id": run_id}).json()
    assert feedback["id"] == saved.json()["id"]
    range_params = {"from": "2026-12-15", "to": "2026-12-16"}
    metrics = "/api/dev/metrics/adlc"
    [point] = client.get(metrics, headers=headers, params=range_params).json()["series"]
    assert point["runs"] == 1 and point["feedback_ratios"]["correct"] == 1
    if database_configured:
        assert_error(client.get(route, headers=bob, params={"run_id": run_id}), 404, "not_found")
        assert client.get(metrics, headers=bob, params=range_params).json()["series"] == []
        assert client.get(metrics, params=range_params).json()["series"] == []


def test_migration_enforces_account_owner_scope_and_feedback_run_ownership():
    migration = Path(__file__).resolve().parents[1] / "supabase" / "migrations" / "0001_init.sql"
    sql = " ".join(migration.read_text(encoding="utf-8").lower().split())
    for table in ("profiles", "sources", "runs", "feedback"):
        assert f"alter table public.{table} enable row level security" in sql
    assert "array['profiles', 'runs'," in sql
    assert "using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))" in sql
    assert "array['sources', 'articles']" in sql
    assert "using (owner_id is null or owner_id = (select auth.uid()))" in sql
    assert "for delete to authenticated ' 'using (owner_id = (select auth.uid()))" in sql
    policy = sql.split("create policy feedback_owner_all", 1)[1].split(";", 1)[0]
    assert "for all to authenticated" in policy
    assert policy.count("where r.run_id = feedback.run_id and r.owner_id = (select auth.uid())") == 2
