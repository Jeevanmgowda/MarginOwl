import os
import re
import subprocess
import sys
import uuid

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import auth, storage
from app.config import Settings
from app.main import app
from tests.conftest import new_subject, upload
from tests.test_card_images import add_picture
from tests.test_extension import connect
from tests.test_quizzes import add_quiz, submit

SECRET = "s" * 40


def test_every_route_needs_a_session():
    public = {"/config", "/auth/dev", "/auth/session", "/auth/signup", "/auth/refresh", "/auth/signout"}
    public |= {"/extension/token"}
    public |= {"/auth/recover", "/auth/recover/verify", "/auth/password"}  # each needs its own proof
    client = TestClient(app)
    checked = 0
    for path, methods in app.openapi()["paths"].items():
        if path == "/health" or path.removeprefix("/api/v1") in public:
            continue
        for method in methods:
            url = re.sub(r"\{\w+_id\}", str(uuid.uuid4()), path).replace("{page}", "1").replace("{day}", "2027-01-01")
            assert client.request(method, url).status_code == 401, path
            checked += 1
    assert checked > 15


def test_another_student_gets_404_everywhere(client, other_client, book, textbook_pdf, settings):
    card = client.post("cards", json={"subject_id": book["subject_id"], "front": "Q", "back": "A"}).json()
    theirs = new_subject(other_client)
    rid, sid, cid = book["id"], book["subject_id"], card["id"]
    asked = client.post("tutor/explain", json={"resource_id": rid, "question": "Explain deadlocks"})
    conversation = asked.text.split('"conversation_id": "')[1][:36]
    deck = client.post("decks", json={"subject_id": sid, "name": "Exam"}).json()["id"]
    settings(ai_provider="demo")
    suggestion = client.post("cards/suggestions", json={"resource_id": rid}).json()["suggestions"][0]["id"]
    quiz = add_quiz(client, book, ideas=[{0: "A wrong idea"}])
    attempt = submit(client, quiz, {0: 0}).json()["id"]
    concept = client.get("learning/mastery").json()["concepts"][0]["id"]
    misconception = client.get("learning/misconceptions").json()[0]["id"]
    question = client.get(f"quizzes/{quiz}").json()["questions"][0]["id"]
    my_book = upload(other_client, theirs, textbook_pdf).json()
    submit(other_client, add_quiz(other_client, my_book), {0: 1})
    my_concept = other_client.get("learning/mastery").json()["concepts"][0]["id"]
    their_extension = connect(other_client)
    found = their_extension.post("extension/search", json={"text": "Four conditions must hold for a deadlock."})
    assert found.status_code == 200
    assert found.json()["documents"] == 1
    assert all(p["resource_id"] != rid for p in found.json()["passages"])
    connect(client)
    note_body = {"subject_id": sid, "title": "Private", "body": "My notes"}
    note = client.post("notes", json=note_body).json()["id"]
    assert other_client.get("notes").json() == []
    assert other_client.get("study/search", params={"q": "My notes"}).json() == []
    assert other_client.get("study/forecast").json()["due"] == 0
    passage = client.post("passages", json={"subject_id": sid, "text": "Kept"}).json()["id"]
    connection = client.get("me/extensions").json()[0]["id"]
    text = {"front": "x", "back": "y"}
    edit = {**text, "kind": "basic", "hint": "", "choices": [], "deck_id": None}
    my_card = other_client.post("cards", json={**text, "subject_id": theirs}).json()["id"]
    mark = {"page_number": 85, "start": 0, "quote": "Deadlocks"}
    highlight = client.post(f"resources/{rid}/highlights", json=mark).json()
    image = add_picture(client, sid).json()[0]["picture"]["id"]
    attempts = [
        ("GET", f"card-images/{image}", None),
        ("POST", f"papers/{rid}", None),
        ("POST", f"resources/{rid}/reading", {"page": 1, "seconds": 5}),
        ("DELETE", f"papers/{rid}", None),
        ("GET", f"resources/{rid}", None),
        ("GET", f"resources/{rid}/file", None),
        ("GET", f"resources/{rid}/conversation", None),
        ("PUT", f"resources/{rid}/position", {"page": 1}),
        ("POST", f"resources/{rid}/retry", None),
        ("GET", f"resources/{rid}/search?q=deadlock", None),
        ("GET", f"resources/{rid}/marks", None),
        ("PUT", f"resources/{rid}/bookmarks/1", None),
        ("DELETE", f"resources/{rid}/bookmarks/1", None),
        ("POST", f"resources/{rid}/highlights", mark),
        ("DELETE", f"highlights/{highlight['id']}", None),
        ("DELETE", f"resources/{rid}", None),
        ("PUT", f"subjects/{sid}", {"name": "Mine now"}),
        ("DELETE", f"subjects/{sid}", None),
        ("PUT", f"cards/{cid}", edit),
        ("PUT", f"cards/{my_card}", {**edit, "deck_id": deck}),
        ("PUT", f"decks/{deck}", {"name": "Mine now"}),
        ("DELETE", f"decks/{deck}", None),
        ("POST", "decks", {"subject_id": sid, "name": "Mine"}),
        ("POST", "cards", {**text, "subject_id": theirs, "deck_id": deck}),
        ("POST", "cards", {**text, "subject_id": theirs, "suggestion_id": suggestion}),
        ("POST", "cards/suggestions", {"resource_id": rid}),
        ("DELETE", f"cards/suggestions/{suggestion}", None),
        ("POST", "quizzes", {"resource_id": rid}),
        ("GET", f"quizzes/{quiz}", None),
        ("POST", f"quizzes/{quiz}/attempts", {"operation_id": str(uuid.uuid4()), "answers": []}),
        ("GET", f"attempts/{attempt}", None),
        ("POST", f"attempts/{attempt}/mark", None),
        ("POST", f"quizzes/{quiz}/draft", None),
        ("PUT", f"quizzes/{quiz}/draft", {"operation_id": str(uuid.uuid4()), "answers": []}),
        ("GET", f"learning/concepts/{concept}", None),
        ("PUT", f"learning/concepts/{concept}/definition", {"definition": "Private"}),
        ("PUT", f"learning/concepts/{concept}", {"name": "Mine now"}),
        ("PUT", f"learning/concepts/{concept}/needs", {"needs": []}),
        ("PUT", f"learning/concepts/{my_concept}/needs", {"needs": [concept]}),
        ("POST", f"learning/concepts/{my_concept}/join", {"into": concept}),
        ("POST", f"learning/concepts/{concept}/join", {"into": my_concept}),
        ("POST", f"learning/misconceptions/{misconception}/join", {"into": misconception}),
        ("POST", f"attempts/{attempt}/questions/{question}/reason", {"text": "I thought so"}),
        ("PUT", f"attempts/{attempt}/questions/{question}/reason", {"belief": ""}),
        ("GET", f"learning/misconceptions/{misconception}", None),
        ("PUT", f"learning/misconceptions/{misconception}", {"dismissed": True}),
        ("POST", f"learning/misconceptions/{misconception}/quiz", None),
        ("PUT", "plan/topics", {"resource_id": rid, "chapter": "Chapter 7 Deadlocks"}),
        ("DELETE", f"me/extensions/{connection}", None),
        ("DELETE", f"passages/{passage}", None),
        ("POST", "notes", note_body),
        ("GET", f"notes/{note}", None),
        ("PUT", f"notes/{note}", note_body),
        ("PUT", f"notes/{note}", {**note_body, "subject_id": theirs}),
        ("DELETE", f"notes/{note}", None),
        (
            "POST",
            "study/guide",
            {"mode": "teach", "resources": [rid], "topic": "Locks", "language": "en", "explanation": "Test"},
        ),
        (
            "POST",
            "study/emergency",
            {
                "subject_id": sid,
                "deadline": "2028-01-01T00:00:00Z",
                "sleep": "22:00",
                "wake": "07:00",
                "pause": 5,
                "block": 20,
                "minutes": 40,
            },
        ),
        ("POST", "passages", {"subject_id": sid, "text": "Mine"}),
        ("DELETE", f"quizzes/{quiz}", None),
        ("GET", f"cards/{cid}/reviews", None),
        ("DELETE", f"cards/{cid}", None),
        ("POST", "cards", {**text, "subject_id": sid}),
        ("POST", "cards", {**text, "subject_id": theirs, "source_resource_id": rid}),
        ("POST", "reviews", {"operation_id": str(uuid.uuid4()), "card_id": cid, "rating": 3}),
        ("POST", "tutor/explain", {"resource_id": rid, "question": "Explain deadlocks"}),
    ]
    for method, path, body in attempts:
        r = other_client.request(method, path, json=body)
        assert r.status_code == 404, f"{method} {path} gave {r.status_code}"
    assert other_client.delete(f"cards/{my_card}").status_code == 204
    assert other_client.delete(f"subjects/{theirs}").status_code == 204
    for path in (
        "resources",
        "cards",
        "decks",
        "cards/suggestions",
        "quizzes",
        "learning/misconceptions",
        "passages",
        f"passages?subject_id={sid}",
        f"resources?subject_id={sid}",
        f"cards?subject_id={sid}",
    ):
        assert other_client.get(path).json() == []
    assert other_client.get("learning/mastery").json()["concepts"] == []
    assert other_client.get(f"reviews/due?subject_id={sid}").json()["total"] == 0
    assert other_client.get(f"reviews/due?deck_id={deck}").json()["total"] == 0
    assert client.get(f"resources/{rid}").status_code == 200
    # A conversation id from someone else's account must not work with your own document either.
    r = client.post("tutor/explain", json={"resource_id": rid, "question": "hi", "conversation_id": conversation})
    assert r.status_code == 200


def test_forged_tokens_are_rejected(client):
    claims = {"sub": str(uuid.uuid4()), "aud": "authenticated", "iss": "marginowl-dev", "exp": 9_999_999_999}
    for token in (jwt.encode(claims, SECRET, "HS256"), jwt.encode(claims, None, "none"), "junk"):
        forged = TestClient(app, cookies={"mo_access": token})
        assert forged.get("/api/v1/me").status_code == 401


def test_dev_shortcuts_cannot_run_in_production():
    for bad in ({"auth_mode": "dev", "dev_auth_secret": SECRET}, {"ai_provider": "demo"}):
        values = {"auth_mode": "supabase", "supabase_url": "https://x", "supabase_anon_key": "k", **bad}
        with pytest.raises(ValidationError):
            Settings(env="production", **values)


def test_supabase_session(settings, monkeypatch):
    url = "https://project.supabase.co"
    settings(auth_mode="supabase", supabase_url=url, supabase_anon_key="anon", supabase_jwt_secret=SECRET)
    claims = {"sub": str(uuid.uuid4()), "email": "a@b.co", "aud": "authenticated", "iss": f"{url}/auth/v1"}
    good = jwt.encode({**claims, "exp": 9_999_999_999}, SECRET, "HS256")
    expired = jwt.encode({**claims, "exp": 1}, SECRET, "HS256")
    calls = []

    def request(method, target, json, headers, timeout):
        calls.append((target, json))
        ok = json.get("password") == "correct-horse" or json.get("refresh_token") == "r1"
        body = {"access_token": good, "refresh_token": "r2"} if ok else {"msg": "Invalid login credentials"}
        return httpx.Response(200 if ok else 400, json=body)

    monkeypatch.setattr(auth.httpx, "request", request)
    client = TestClient(app, base_url="http://testserver/api/v1/")
    assert client.post("auth/dev", json={"email": "a@b.co"}).status_code == 404
    assert client.post("auth/session", json={"email": "a@b.co", "password": "wrong-password"}).status_code == 401
    r = client.post("auth/session", json={"email": "a@b.co", "password": "correct-horse"})
    assert r.status_code == 204
    assert all("HttpOnly" in c and "samesite=lax" in c.lower() for c in r.headers.get_list("set-cookie"))
    assert client.get("me").json()["email"] == "a@b.co"
    client.cookies.clear()
    client.cookies.set("mo_access", expired)
    client.cookies.set("mo_refresh", "r1")
    assert client.get("me").status_code == 401
    assert client.post("auth/refresh").status_code == 204
    assert calls[-1][1] == {"refresh_token": "r1"}


def test_supabase_storage_requests(settings, monkeypatch):
    settings(storage_backend="supabase", supabase_url="https://p.supabase.co", supabase_service_role_key="svc")
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.headers["authorization"]))
        return httpx.Response(200, content=b"pdf")

    mock = httpx.Client(transport=httpx.MockTransport(handler))
    for method in ("get", "post", "delete"):
        monkeypatch.setattr(storage.httpx, method, getattr(mock, method))
    storage.save("u/r.pdf", b"pdf")
    assert storage.read("u/r.pdf") == b"pdf"
    storage.delete("u/r.pdf")
    path = "/storage/v1/object/resources/u/r.pdf"
    assert seen == [(m, path, "Bearer svc") for m in ("POST", "GET", "DELETE")]


def test_large_bodies_are_refused_before_they_are_read(settings):
    client = TestClient(app)
    settings(max_upload_bytes=1024 * 1024)
    large = b"x" * (3 * 1024 * 1024 + 1)
    r = client.post("/api/v1/resources", files={"file": ("a.pdf", large)})
    assert r.status_code == 413 and "1 MB" in r.json()["detail"]
    assert client.post("/api/v1/notes", content=large).status_code == 413
    assert client.post("/api/v1/notes", content=iter([b"{}"])).status_code == 411  # without a length
    assert client.post("/api/v1/resources", files={"file": ("a.pdf", b"x")}).status_code == 401
    # Neither Content-Length nor Transfer-Encoding: streamed ASGI frames still hit 413.
    sent: list[dict] = []
    chunks = iter([b"x" * (2 * 1024 * 1024), b"x" * (1024 * 1024 + 1)])

    async def receive():
        body = next(chunks, None)
        if body is None:
            return {"type": "http.request", "body": b"", "more_body": False}
        return {"type": "http.request", "body": body, "more_body": True}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "2",
        "method": "POST",
        "scheme": "https",
        "path": "/api/v1/notes",
        "raw_path": b"/api/v1/notes",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "server": ("testserver", 443),
        "client": ("127.0.0.1", 12345),
    }
    import asyncio
    import json

    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    assert start["status"] == 413 and "2 MB" in json.loads(body)["detail"]


def test_the_documentation_page_is_only_for_development():
    code = "from app.main import app; print(app.openapi_url)"
    env = os.environ | {"MARGINOWL_AUTH_MODE": "supabase", "MARGINOWL_SUPABASE_URL": "https://x.supabase.co"}
    env |= {"MARGINOWL_ENV": "production", "MARGINOWL_SUPABASE_ANON_KEY": "x"}
    run = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
    assert run.stdout.strip() == "None", run.stderr  # without it there is no page either
