import os
import subprocess
import sys
import time
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete

from app import limits, orphans, storage
from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import AiControl
from tests.test_tutor import explain, fake_ai


@pytest.fixture
def boss(other_client, settings):
    settings(admin_ids=other_client.get("me").json()["id"].upper() + ", someone-else")
    yield other_client
    with SessionLocal() as db:  # it is for everybody, so also for the other tests
        db.execute(delete(AiControl))
        db.commit()


def test_only_admins_see_the_page(client, boss):
    assert boss.get("me").json()["is_admin"] and not client.get("me").json()["is_admin"]
    me = client.get("me").json()["id"]
    for method, path, body in (
        ("GET", "admin/usage", None),
        ("PUT", "admin/ai", {"paused": True, "monthly_token_ceiling": None}),
        ("PUT", f"admin/students/{me}", {"ai_blocked": False}),
    ):
        assert client.request(method, path, json=body).status_code == 404
        assert boss.request(method, path, json=body).status_code in (200, 204)
    assert boss.put(f"admin/students/{uuid.uuid4()}", json={"ai_blocked": True}).status_code == 404


def test_usage_and_stopping_it(client, boss, book, settings, monkeypatch):
    fake_ai(monkeypatch, settings, "Fine [P1].")
    settings(ai_input_price=10_000.0, ai_output_price=50_000.0)
    before = boss.get("admin/usage").json()
    assert explain(client, book["id"], "Explain deadlocks")[-1][0] == "done"
    now = boss.get("admin/usage").json()
    assert now["tokens"] - before["tokens"] == 120
    assert now["cost"] - before["cost"] == pytest.approx(2.0)  # 100 tokens in and 20 out
    assert now["days"][-1]["answers"] - before["days"][-1]["answers"] == 1
    me = client.get("me").json()
    [mine] = [x for x in now["top"] if x["id"] == me["id"]]
    assert (mine["tokens"], mine["requests"], mine["email"]) == (120, 1, me["email"])

    found = boss.get("admin/usage", params={"email": me["email"][5:20].upper()}).json()["top"]
    assert [x["id"] for x in found] == [me["id"]]
    assert boss.get("admin/usage", params={"email": "%"}).json()["top"] == []

    ask = {"resource_id": book["id"], "question": "Explain deadlocks"}
    boss.put(f"admin/students/{me['id']}", json={"ai_blocked": True})
    refused = client.post("tutor/explain", json=ask)
    assert refused.status_code == 403 and "your account" in refused.json()["detail"]
    boss.put(f"admin/students/{me['id']}", json={"ai_blocked": False})
    boss.put("admin/ai", json={"paused": True, "monthly_token_ceiling": None})
    assert "everyone" in client.post("tutor/explain", json=ask).json()["detail"]
    boss.put("admin/ai", json={"paused": False, "monthly_token_ceiling": 1})
    assert client.post("tutor/explain", json=ask).status_code == 429
    assert boss.get("admin/usage").json()["ceiling"] == 1
    boss.put("admin/ai", json={"paused": False, "monthly_token_ceiling": None})
    assert client.post("tutor/explain", json=ask).status_code == 200


def test_too_many_requests(client, other_client, settings, monkeypatch):
    minute = time.time() // 60 * 60 + 3600  # one in which nobody has counted yet
    monkeypatch.setattr(limits.time, "time", lambda: minute + 30)
    settings(requests_per_minute=3, sign_ins_per_minute=2)
    assert [client.get("me").status_code for _ in range(4)] == [200, 200, 200, 429]
    assert client.get("me").headers["retry-after"] == "30"
    assert other_client.get("me").status_code == 200  # everybody has their own count
    visitor = TestClient(app, base_url="http://testserver/api/v1/")
    body = {"email": "a@example.com"}
    assert [visitor.post("auth/dev", json=body).status_code for _ in range(3)] == [204, 204, 429]
    monkeypatch.setattr(limits.time, "time", lambda: minute + 60)
    assert client.get("me").status_code == 200


def test_files_without_a_document(client, book, monkeypatch, capsys):
    folder = client.get("me").json()["id"]
    for name in ("old.pdf", "new.pdf"):
        storage.save(f"{folder}/{name}", b"x")
    old = time.time() - 2 * 24 * 3600
    for path in (get_settings().storage_dir / folder).iterdir():
        if path.name != "new.pdf":  # the file of the document is old as well
            os.utime(path, (old, old))
    monkeypatch.setattr(sys, "argv", ["orphans"])
    orphans.main()
    assert f"{folder}/old.pdf" in capsys.readouterr().out
    with SessionLocal() as db:
        assert [k for k in orphans.find(db) if k.startswith(folder)] == [f"{folder}/old.pdf"]
    monkeypatch.setattr(sys, "argv", ["orphans", "--yes"])
    orphans.main()
    assert {k for k, _ in storage.files() if k.startswith(folder)} == {
        f"{folder}/new.pdf",
        f"{folder}/{book['id']}.pdf",
    }
    assert client.get(f"resources/{book['id']}/file").status_code == 200


def test_listing_files_at_supabase(settings, monkeypatch):
    settings(storage_backend="supabase", supabase_url="https://p.supabase.co", supabase_service_role_key="svc")
    names = [{"name": f"{i}.pdf", "created_at": "2026-01-01T00:00:00.000Z"} for i in range(1001)]

    def post(url, json, headers, timeout):
        assert url.endswith("/object/list/resources")
        items = names if json["prefix"] == "u/" else [{"name": "u", "created_at": None}]
        found = items[json["offset"] : json["offset"] + json["limit"]]
        return httpx.Response(200, json=found, request=httpx.Request("POST", url))

    monkeypatch.setattr(storage.httpx, "post", post)
    found = list(storage.files())
    assert len(found) == 1001 and found[0][0] == "u/0.pdf"
    assert datetime.now(UTC) - found[0][1] > timedelta(days=1)


@pytest.mark.skipif(sys.platform != "linux", reason="other systems have no such limit")
def test_the_worker_cannot_take_all_memory():
    code = (
        "from app import worker\n"
        "worker.MemoryLimit().after_process_boot(worker.broker)\n"
        "try:\n    bytearray(3 * 1024**3)\nexcept MemoryError:\n    print('stopped')\n"
    )
    env = os.environ | {"MARGINOWL_WORKER_MEMORY_MB": "2048"}
    run = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
    assert run.stdout.strip() == "stopped", run.stderr
