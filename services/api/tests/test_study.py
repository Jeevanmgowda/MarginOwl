import json
import uuid
from datetime import UTC, datetime, timedelta

from app import ai
from app.db import SessionLocal
from app.models import Card
from tests.conftest import upload
from tests.test_quiz_drafts import finish, open_draft, started_earlier, written
from tests.test_quizzes import add_quiz, line, make, submit
from tests.test_tutor import fake_ai


def test_revisions_citations_links_and_search(client, book, other_client):
    body = {
        "title": "Concurrency",
        "body": "# Mutex",
        "subject_id": book["subject_id"],
        "resource_id": book["id"],
        "page": 85,
    }
    assert client.post("notes", json=body | {"page": 101}).status_code == 422
    first = client.post("notes", json=body).json()
    linked = client.post("notes", json=body | {"links": [first["id"]]}).json()
    assert linked["versions"][0]["links"] == [first["id"]]
    path = f"notes/{first['id']}"
    assert client.put(path, json=body).status_code == 409
    versions = client.put(path, json=body | {"revision": 1, "body": "A uniqueexample"}).json()["versions"]
    assert [v["body"] for v in versions] == ["# Mutex", "A uniqueexample"]
    assert client.get("study/search?q=uniqueexample").json()[0]["id"] == first["id"]
    assert other_client.get("study/search?q=uniqueexample").json() == []
    assert client.delete(path).status_code == 204


def test_teach_back_is_grounded_and_ungraded(client, book, settings):
    settings(ai_provider="demo")
    data = {
        "mode": "teach",
        "topic": "deadlock",
        "resources": [book["id"]],
        "language": "kn",
        "explanation": "Processes wait forever",
    }
    first = client.post("study/guide", json=data).json()
    assert first["sources"][0]["page_number"] == 85
    answer = client.post(
        "study/guide",
        json=data | {"question": first["feedback"]["question"], "clarification": "A waits for B and B for A"},
    ).json()
    assert set(answer["feedback"]) == {"accuracy", "completeness", "clarity", "application", "gaps", "revision"}
    assert client.get("learning/mastery").json()["concepts"] == []
    assert client.post("study/guide", json=data | {"topic": "photosynthesis"}).json()["feedback"] == {}


def test_guide_checks_model_output_and_language(client, book, settings, monkeypatch):
    seen = fake_ai(monkeypatch, settings, '{"bad":1}')
    monkeypatch.setattr(ai, "mode", lambda: "live")
    data = {"mode": "teach", "topic": "deadlock", "resources": [book["id"]], "language": "hi", "explanation": "Explain"}
    assert client.post("study/guide", json=data).status_code == 502
    assert "Hindi" in seen["system"]


def test_compare_keeps_distinct_sources(client, book, textbook_pdf, settings):
    settings(ai_provider="demo")
    second = upload(client, book["subject_id"], textbook_pdf + b"\n%another", "second.pdf").json()
    data = {"mode": "compare", "language": "en", "topic": "deadlock", "resources": [book["id"], second["id"]]}
    result = client.post("study/guide", json=data).json()
    assert {p["resource_id"] for p in result["sources"]} == set(data["resources"])
    assert result["feedback"]["differences"]
    assert client.post("study/guide", json=data | {"resources": [book["id"]] * 2}).status_code == 422


def test_suggestion_needs_confirmation(client, book, settings):
    settings(ai_provider="demo")
    submit(client, add_quiz(client, book, concepts=("Locks", "Deadlock")), {0: 1, 1: 0})
    a, b = client.get("learning/mastery").json()["concepts"]
    body = {"mode": "link", "topic": "deadlock", "concept_id": a["id"], "language": "en", "resources": [book["id"]]}
    assert client.post("study/guide", json=body).json()["suggested"] == b["id"]
    assert client.get("learning/mastery").json()["edges"] == []


def test_exam_flags_clock_and_penalty(client, book, settings, monkeypatch):
    fake_ai(monkeypatch, settings, line("One?"), line("Two?"))
    exam = {"syllabus": "Deadlock", "date": "2028-01-01", "marks": 20, "penalty": 2, "difficulty": "advanced"}
    quiz = make(client, book, time_limit=5, exam=exam)["quiz"]["id"]
    draft = open_draft(client, quiz)
    first, second = draft["questions"]
    data = {
        "operation_id": draft["operation_id"],
        "flags": [second["id"]],
        "answers": [{"question_id": first["id"], "choice": first["options"].index("Paging")}],
    }
    path = f"quizzes/{quiz}/draft"
    assert client.put(path, json=data | {"flags": [str(uuid.uuid4())]}).status_code == 422
    assert client.put(path, json=data).status_code == 204
    assert open_draft(client, quiz)["flags"] == data["flags"]
    started_earlier(quiz, minutes=6)
    result = finish(
        client, quiz, draft, {"question_id": second["id"], "choice": second["options"].index("Hold and wait")}
    ).json()
    assert result["late"] and result["score"] == -2


def test_workload_and_emergency_constraints(client, book):
    client.post("cards", json={"subject_id": book["subject_id"], "front": "First", "back": "Second"}).raise_for_status()
    forecast = client.get("study/forecast").json()
    assert forecast["due"] == forecast["sparse"] == 1
    assert not forecast["risks"] and len(forecast["days"]) == 14
    deadline = datetime.now(UTC) + timedelta(days=2)
    data = {
        "subject_id": book["subject_id"],
        "deadline": deadline.isoformat(),
        "block": 20,
        "minutes": 40,
        "pause": 10,
        "sleep": "22:00",
        "wake": "07:00",
    }
    result = client.post("study/emergency", json=data).json()
    assert result["sessions"]
    last = None
    totals = {}
    for item in result["sessions"]:
        start, end = datetime.fromisoformat(item["start"]), datetime.fromisoformat(item["end"])
        assert 7 <= start.hour < 22 and end <= deadline
        assert not last or start - last >= timedelta(minutes=10)
        totals[start.date()] = totals.get(start.date(), timedelta()) + (end - start)
        last = end
    assert max(totals.values()) <= timedelta(minutes=40)
    assert client.post("study/emergency", json=data | {"wake": "22:00"}).status_code == 422


def test_written_exam_partial_credit_and_style_paper(client, book, textbook_pdf, settings, monkeypatch):
    second = upload(client, book["subject_id"], textbook_pdf + b"\n%past", "past.pdf").json()
    seen = fake_ai(monkeypatch, settings, written())
    exam = {
        "syllabus": "Deadlock",
        "date": "2028-01-01",
        "marks": 10,
        "penalty": 0,
        "difficulty": "advanced",
        "paper_id": second["id"],
    }
    quiz = make(client, book, count=1, kind="written", time_limit=15, exam=exam)["quiz"]["id"]
    assert "past paper extracts" in seen["messages"][0]["content"]
    draft = open_draft(client, quiz)
    done = finish(client, quiz, draft, {"question_id": draft["questions"][0]["id"], "text": "mutual exclusion"}).json()
    assert done["score"] is None
    marks = {"question": "Q1", "points": [{"met": True}, {"met": False}], "feedback": "Missing one point"}
    fake_ai(monkeypatch, settings, json.dumps(marks))
    result = client.post(f"attempts/{done['id']}/mark").json()
    assert result["score"] == 5
    assert client.get("learning/mastery").json()["concepts"] == []


def test_forecast_shows_low_recall_only_with_unaided_history(client, book):
    submit(client, add_quiz(client, book, concepts=["Locks"]), {0: 1})
    item = client.post(
        "cards",
        json={
            "subject_id": book["subject_id"],
            "front": "A",
            "back": "B",
            "source_resource_id": book["id"],
            "source_page": 85,
        },
    ).json()
    with SessionLocal() as db:
        card = db.get_one(Card, uuid.UUID(item["id"]))
        card.created_at = datetime.now(UTC) - timedelta(days=100)
        db.commit()
    for i in range(4):
        client.post(
            "reviews",
            json={
                "operation_id": str(uuid.uuid4()),
                "card_id": item["id"],
                "rating": 1,
                "age_ms": (90 - i) * 86400000,
                "hint_used": i == 0,
            },
        ).raise_for_status()
        forecast = client.get("study/forecast").json()
        if i < 3:
            assert forecast["risks"] == []
    assert forecast["risks"][0]["name"] == "Locks"


def test_a_derivation_gets_a_hint(client, book, settings):
    body = {"mode": "derive", "topic": "Deadlock", "resources": [book["id"]], "language": "en", "explanation": "x = 1"}
    settings(ai_provider="demo")
    out = client.post("study/guide", json=body).json()
    assert set(out["feedback"]) == {"check", "next"} and out["sources"][0]["page_number"] == 85
    assert client.post("study/guide", json={**body, "explanation": ""}).status_code == 422
