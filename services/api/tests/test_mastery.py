import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.mastery import beta_quantile
from app.models import QuizAttempt
from tests.conftest import new_subject, sign_in
from tests.test_quizzes import add_quiz, line, make, submit
from tests.test_tutor import fake_ai


def mastery(client):
    return {c["name"]: c for c in client.get("learning/mastery").json()["concepts"]}


def move_back(attempt, hours):
    """Pretend that an attempt was submitted earlier."""
    with SessionLocal() as db:
        row = db.scalar(select(QuizAttempt).where(QuizAttempt.id == uuid.UUID(attempt.json()["id"])))
        row.submitted_at -= timedelta(hours=hours)
        db.commit()


def test_beta_quantile():
    # With b = 1 the answer is known: p to the power of 1/a.
    assert beta_quantile(0.1, 4, 1) == pytest.approx(0.1**0.25, abs=1e-6)
    assert beta_quantile(0.5, 5, 5) == pytest.approx(0.5, abs=1e-6)
    assert 0.45 < beta_quantile(0.1, 600, 600) < 0.5


def test_concepts_in_one_quiz_are_counted_separately(client, book):
    submit(client, add_quiz(client, book, concepts=("Deadlock", "Paging", " deadlock ", "")), {0: 1, 1: 0, 2: 1, 3: 0})
    found = mastery(client)
    assert {n: (c["correct"], c["answered"]) for n, c in found.items()} == {"deadlock": (2, 2), "Paging": (0, 1)}


def test_an_estimate_needs_three_first_tries(client, book):
    submit(client, add_quiz(client, book, concepts=["A", "A"]), {0: 1, 1: 1})
    assert (mastery(client)["A"]["estimate"], mastery(client)["A"]["low"]) == (None, None)
    submit(client, add_quiz(client, book, concepts=["A"]), {0: 0})
    c = mastery(client)["A"]
    assert (c["correct"], c["answered"]) == (2, 3)
    assert c["estimate"] == pytest.approx(3 / 5) and c["low"] < c["estimate"] < c["high"]


def test_retakes_and_blanks_never_count(client, book):
    quiz = add_quiz(client, book, concepts=["A", "A", "A"])
    submit(client, quiz, {0: 0})
    submit(client, quiz, {0: 1, 1: 1, 2: 1})
    c = mastery(client)["A"]
    assert (c["correct"], c["answered"], c["skipped"], c["repeats"], c["estimate"]) == (0, 1, 2, 3, None)
    evidence = client.get(f"learning/concepts/{c['id']}").json()["evidence"]
    assert [e["kind"] for e in evidence] == ["repeat"] * 3 + ["skipped"] * 2 + ["first"]


@pytest.mark.parametrize(("hours", "delayed"), [(23, 0), (25, 2)])
def test_new_questions_after_a_day_are_delayed_checks(client, book, hours, delayed):
    move_back(submit(client, add_quiz(client, book, concepts=["A", "A"]), {0: 1, 1: 1}), hours)
    submit(client, add_quiz(client, book, concepts=["A", "A"]), {0: 1, 1: 0})
    c = mastery(client)["A"]
    # Questions in the same quiz are never delayed with respect to each other.
    assert (c["answered"], c["delayed_answered"], c["delayed_correct"]) == (4, delayed, delayed // 2)


def test_a_retake_in_between_restarts_the_delay(client, book):
    quiz = add_quiz(client, book, concepts=["A"])
    move_back(submit(client, quiz, {0: 1}), 30)
    submit(client, quiz, {0: 1})
    submit(client, add_quiz(client, book, concepts=["A"]), {0: 1})
    assert mastery(client)["A"]["delayed_answered"] == 0


def test_the_same_name_elsewhere_is_another_concept(client, book):
    submit(client, add_quiz(client, book, concepts=["A"]), {0: 0})
    submit(client, add_quiz(client, {**book, "subject_id": new_subject(client, "Networks")}, concepts=["A"]), {0: 1})
    concepts = client.get("learning/mastery").json()["concepts"]
    assert sorted(c["correct"] for c in concepts) == [0, 1]
    assert len({c["id"] for c in concepts}) == 2
    assert sign_in(f"{uuid.uuid4().hex}@example.com").get("learning/mastery").json()["concepts"] == []


def test_generated_questions_reuse_concepts(client, book, monkeypatch, settings):
    submit(client, add_quiz(client, book, concepts=["Deadlock"]), {0: 1})
    old = mastery(client)["Deadlock"]
    seen = fake_ai(monkeypatch, settings, line("One?", concept="deadlock"), line("Two?", concept=""))
    quiz = make(client, book)["quiz"]["id"]
    assert "Deadlock" in seen["messages"][0]["content"].split("<existing_concepts>")[1]
    results = submit(client, quiz, {0: 0}).json()["results"]
    assert [r["concept_id"] for r in results] == [old["id"], None]
    assert mastery(client)["Deadlock"]["answered"] == 2


def test_a_concept_stays_hidden_until_it_was_answered(client, book):
    quiz = add_quiz(client, book, concepts=["SECRET"])
    assert client.get("learning/mastery").json()["concepts"] == []
    concept = submit(client, quiz, {}).json()["results"][0]["concept_id"]
    assert client.get(f"learning/concepts/{concept}").json()["concept"]["skipped"] == 1
    client.delete(f"quizzes/{quiz}")
    assert client.get(f"learning/concepts/{concept}").status_code == 404


def test_map_edges_sources_and_definition(client, book, other_client):
    quiz = add_quiz(client, book, concepts=["Locks", "Deadlocks"])
    assert client.get("learning/mastery").json()["edges"] == []
    submit(client, quiz, {0: 1, 1: 0})
    submit(client, quiz, {0: 0, 1: 1})
    found = mastery(client)
    a, b = found["Locks"]["id"], found["Deadlocks"]["id"]
    path = f"learning/concepts/{b}"
    client.put(f"{path}/needs", json={"needs": [a]}).raise_for_status()
    assert client.get("learning/mastery").json()["edges"] == [{"prerequisite": a, "concept": b}]
    assert other_client.get("learning/mastery").json()["edges"] == []
    client.put(f"{path}/definition", json={"definition": "  Circular wait  "}).raise_for_status()
    detail = client.get(path).json()
    assert detail["definition"] == "Circular wait"
    assert len(detail["sources"]) == 1
    assert detail["sources"][0]["resource_id"] == book["id"]
    assert detail["sources"][0]["page"] == 85
    assert client.put(f"{path}/definition", json={"definition": "x" * 4001}).status_code == 422
    joined = client.post(f"{path}/join", json={"into": a}).json()
    assert joined["definition"] == "Circular wait"
    assert client.get("learning/mastery").json()["edges"] == []
