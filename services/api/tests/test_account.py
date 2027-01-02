import json
import uuid
from pathlib import Path

import httpx
import jwt
import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from app import account, auth, storage
from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import Base, Paper, Profile, Suggestion
from tests.conftest import new_subject
from tests.test_card_images import add_picture
from tests.test_extension import connect
from tests.test_quizzes import add_quiz, submit

SECRET = "s" * 40
URL = "https://project.supabase.co"


def fill(client, book):
    """Put at least one row in every table."""
    rid = book["id"]
    client.post(
        "notes", json={"subject_id": book["subject_id"], "title": "Test", "body": "My notes"}
    ).raise_for_status()
    client.post("tutor/explain", json={"resource_id": rid, "question": "Explain deadlocks"})
    client.put(f"resources/{rid}/bookmarks/3")
    client.post(f"resources/{rid}/highlights", json={"page_number": 85, "start": 3, "quote": "a set of processes"})
    deck = client.post("decks", json={"subject_id": book["subject_id"], "name": "Exam"}).json()
    with SessionLocal() as db:  # written directly, because no AI provider runs here
        db.add(
            Suggestion(
                user_id=uuid.UUID(client.get("me").json()["id"]),
                subject_id=uuid.UUID(book["subject_id"]),
                deck_id=uuid.UUID(deck["id"]),
                front="Q",
                back="A",
            )
        )
        db.commit()
    quiz = add_quiz(client, book, ideas=[{0: "A wrong idea"}])
    submit(client, quiz, {0: 1})
    client.post(f"quizzes/{quiz}/draft")
    client.post("passages", json={"subject_id": book["subject_id"], "text": "Kept"})
    submit(client, add_quiz(client, book, concepts=["Paging", "Frames"]), {0: 1})
    ids = {c["name"]: c["id"] for c in client.get("learning/mastery").json()["concepts"]}
    client.put(f"learning/concepts/{ids['Paging']}/needs", json={"needs": [ids["Frames"]]})
    client.put("plan/topics", json={"resource_id": rid, "chapter": "Chapter 7 Deadlocks", "importance": "high"})
    client.put("plan/days/2027-01-01", json={"minutes": 0})
    client.put("plan/days/2027-01-02", json={"minutes": 0, "every_week": True})
    card = client.post("cards", json={"subject_id": book["subject_id"], "front": "Q", "back": "ಉತ್ತರ"}).json()
    client.post("reviews", json={"operation_id": str(uuid.uuid4()), "card_id": card["id"], "rating": 3})
    add_picture(client, book["subject_id"]).raise_for_status()
    client.post(f"resources/{rid}/reading", json={"page": 3, "seconds": 40}).raise_for_status()
    with SessionLocal() as db:
        me = uuid.UUID(client.get("me").json()["id"])
        db.add(Paper(resource_id=uuid.UUID(rid), user_id=me, questions=[], left_out=0, pages_read=1))
        db.commit()


def rows(user_id):
    """Rows per table that belong to one student."""
    with SessionLocal() as db:
        return {
            t.name: db.scalar(select(func.count()).select_from(t).where(t.c.user_id == user_id))
            for t in Base.metadata.sorted_tables
            if "user_id" in t.c
        } | {"profiles": db.scalar(select(func.count()).where(Profile.id == user_id))}


def test_profile_is_saved_and_onboarding_happens_once(client):
    me = client.get("me").json()
    assert me["onboarded_at"] is None and me["language"] == "en"
    body = {"display_name": " Asha ", "language": "kn", "explanation_style": "simplify", "daily_minutes": 45}
    saved = client.put("me", json=body).json()
    first = client.get("me").json()["onboarded_at"]
    assert saved["display_name"] == "Asha" and saved["daily_minutes"] == 45
    again = client.put("me", json={**body, "language": "hi"}).json()
    assert again["language"] == "hi"
    assert client.get("me").json()["onboarded_at"] == first
    assert first is not None
    for bad in ({"language": "xx"}, {"daily_minutes": 0}, {"display_name": "x" * 121}, {"study_time": "noon"}):
        assert client.put("me", json=bad).status_code == 422


def test_export_holds_everything_except_derived_text(client, other_client, book):
    fill(client, book)
    new_subject(other_client, "Somebody else's subject")
    r = client.get("me/export")
    assert "attachment" in r.headers["content-disposition"]
    data = json.loads(r.text)
    # A new table must be exported, or listed as derived on purpose.
    assert set(data) | account.NOT_EXPORTED == set(Base.metadata.tables)
    empty = [name for name, items in data.items() if not items]
    assert empty == ["usage_events"]  # no AI provider in tests
    assert "ಉತ್ತರ" in [c["back"] for c in data["cards"]] and "ಉತ್ತರ" in r.text
    assert "Somebody else" not in r.text and "storage_key" not in r.text


def test_deleting_an_account_removes_everything_and_ends_old_sessions(client, other_client, book):
    fill(client, book)
    theirs = new_subject(other_client)
    me = client.get("me").json()
    files = get_settings().storage_dir / me["id"]
    assert list(files.iterdir())
    old_session = TestClient(app, cookies=dict(client.cookies), base_url=str(client.base_url))

    assert client.request("DELETE", "me", json={"email": "wrong@example.com"}).status_code == 422
    assert client.get("me").status_code == 200
    assert client.request("DELETE", "me", json={"email": me["email"].upper()}).status_code == 204
    assert set(rows(uuid.UUID(me["id"])).values()) == {0}
    assert not list(files.iterdir())
    # A tab left open somewhere must not bring the account back.
    assert old_session.get("me").status_code == 401
    assert rows(uuid.UUID(me["id"]))["profiles"] == 0
    assert [x["id"] for x in other_client.get("subjects").json()] == [theirs]


def test_failed_deletion_keeps_the_account(client, book, monkeypatch):
    me = client.get("me").json()

    def broken(key):
        raise OSError("disk")

    monkeypatch.setattr(storage, "delete", broken)
    assert client.request("DELETE", "me", json={"email": me["email"]}).status_code == 502
    assert client.get(f"resources/{book['id']}").status_code == 200


@pytest.fixture
def supabase(settings, monkeypatch):
    settings(auth_mode="supabase", supabase_url=URL, supabase_anon_key="anon", supabase_jwt_secret=SECRET)
    claims = {"sub": str(uuid.uuid4()), "email": "a@b.co", "aud": "authenticated", "iss": f"{URL}/auth/v1"}
    token = jwt.encode({**claims, "exp": 9_999_999_999}, SECRET, "HS256")
    calls, replies = [], {}

    def request(method, url, *, headers, timeout, json=None):
        path = url.removeprefix(f"{URL}/auth/v1/").split("?")[0]
        calls.append((method, path, json, headers.get("Authorization", "")))
        body = {"access_token": token, "refresh_token": "r"}
        return httpx.Response(replies.get(path.split("/")[0], 200), json=body, request=httpx.Request(method, url))

    monkeypatch.setattr(auth.httpx, "request", request)
    client = TestClient(app, base_url="http://testserver/api/v1/")
    return client, calls, replies, token


def test_password_reset(supabase):
    client, calls, replies, token = supabase
    # The reply never reveals whether the account exists.
    for status in (200, 429, 400):
        replies["recover"] = status
        assert client.post("auth/recover", json={"email": "a@b.co"}).status_code == 204
    replies["recover"] = 500
    assert client.post("auth/recover", json={"email": "a@b.co"}).status_code == 502

    new = {"password": "a-new-password"}
    assert client.put("auth/password", json=new).status_code == 401
    replies["verify"] = 403
    r = client.post("auth/recover/verify", json={"token_hash": "abc"})
    assert r.status_code == 401 and "expired" in r.json()["detail"]
    replies["verify"] = 200
    r = client.post("auth/recover/verify", json={"token_hash": "abc"})
    assert r.status_code == 204 and "HttpOnly" in r.headers["set-cookie"]
    assert calls[-1][:3] == ("POST", "verify", {"type": "recovery", "token_hash": "abc"})
    assert client.get("me").status_code == 401  # the link alone does not sign anyone in

    replies["user"] = 422  # a refused password does not use up the link
    assert "not accepted" in client.put("auth/password", json=new).json()["detail"]
    replies["user"] = 200
    assert client.put("auth/password", json=new).status_code == 204
    assert calls[-1] == ("PUT", "user", new, f"Bearer {token}")
    assert client.put("auth/password", json=new).status_code == 401


def test_a_new_password_disconnects_the_extensions(supabase):
    client, _, _, _ = supabase
    assert client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"}).status_code == 204
    extension = connect(client)
    assert extension.get("extension/account").status_code == 200
    client.post("auth/recover/verify", json={"token_hash": "abc"})
    assert client.put("auth/password", json={"password": "a-new-password"}).status_code == 204
    assert extension.get("extension/account").status_code == 401


def test_signing_out_ends_the_session_at_supabase(supabase):
    client, calls, replies, token = supabase
    client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"})
    replies["logout"] = 500  # the cookies go in any case
    assert client.post("auth/signout").status_code == 204
    assert calls[-1] == ("POST", "logout", None, f"Bearer {token}")
    assert client.get("me").status_code == 401
    client.cookies.set("mo_access", "made-up")
    assert client.post("auth/signout").status_code == 204
    assert len([c for c in calls if c[1] == "logout"]) == 1


def test_signing_out_calls_local_logout_and_handles_empty_204(supabase, monkeypatch):
    client, _, _, token = supabase
    real_request = auth.httpx.request
    seen: list[tuple[str, str, str]] = []

    def request(method, url, *, headers, timeout, json=None):
        seen.append((method, url, headers.get("Authorization", "")))
        if "/auth/v1/logout" in url:
            return httpx.Response(204, content=b"", request=httpx.Request(method, url))
        return real_request(method, url, headers=headers, timeout=timeout, json=json)

    monkeypatch.setattr(auth.httpx, "request", request)
    assert client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"}).status_code == 204
    assert client.post("auth/signout").status_code == 204
    assert seen[-1] == ("POST", f"{URL}/auth/v1/logout?scope=local", f"Bearer {token}")
    assert client.get("me").status_code == 401


def test_a_session_cannot_change_the_password(supabase):
    client, calls, _, _ = supabase
    assert client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"}).status_code == 204
    assert client.put("auth/password", json={"password": "a-new-password"}).status_code == 401
    assert calls[-1][1] == "token"


def test_deletion_includes_the_supabase_account(supabase, settings):
    client, calls, replies, _ = supabase
    client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"})
    me = {"email": "a@b.co"}
    assert client.request("DELETE", "me", json=me).status_code == 503  # no service key, so nothing is touched
    settings(supabase_service_role_key="svc")
    replies["admin"] = 500
    assert client.request("DELETE", "me", json=me).status_code == 502
    user_id = client.get("me").json()["id"]
    replies["admin"] = 200
    assert client.request("DELETE", "me", json=me).status_code == 204
    assert calls[-1] == ("DELETE", f"admin/users/{user_id}", None, "Bearer svc")


def test_every_table_is_closed_to_the_public_api():
    with SessionLocal() as db:
        query = "select relname from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace"
        assert list(db.scalars(text(f"{query} and not relrowsecurity"))) == []


def test_models_match_the_migrations():
    command.check(Config(Path(__file__).parents[1] / "alembic.ini"))


def test_signing_out_works_when_the_limit_is_reached(supabase, settings):
    client, calls, _, _ = supabase
    client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"})
    settings(sign_ins_per_minute=0)
    assert client.post("auth/signout").status_code == 204
    assert calls[-1][1] == "token" and "mo_access" not in client.cookies
