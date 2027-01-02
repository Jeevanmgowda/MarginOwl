import json

import pytest

from app import ai
from tests.conftest import upload
from tests.pdfs import make_pdf
from tests.test_quiz_drafts import finish, open_draft, written
from tests.test_quizzes import line, make
from tests.test_tutor import fake_ai

EXAM = {"syllabus": "Deadlock", "date": "2028-01-01", "marks": 20, "penalty": 1, "difficulty": "standard"}


def paper(client, book, name, *questions):
    pages = [["Operating Systems 2025", *questions]]
    made = upload(client, book["subject_id"], make_pdf(pages), name).json()
    assert client.get(f"resources/{made['id']}").json()["status"] == "ready"
    return made["id"]


def asked(quote, topic="Deadlocks", **extra):
    return json.dumps({"page": 1, "number": "1", "quote": quote, "kind": "short", "topic": topic, **extra}) + "\n"


def test_topics_are_counted_over_papers_and_found_in_documents(client, book, settings, monkeypatch):
    first = paper(
        client, book, "2025.pdf", "1. Define a deadlock and its conditions. [5 marks]", "2. What is an inode?"
    )
    second = paper(client, book, "2026.pdf", "1. How can a deadlock be prevented? [15]")
    fake_ai(
        monkeypatch,
        settings,
        asked("Define a deadlock  and its CONDITIONS.", marks=5),
        asked("What is an inode?", "Unheard nonsense", marks=7),
        asked("Explain the banker's algorithm in detail."),  # not in the paper
        asked("What is an inode?", page=9),
    )
    assert client.post(f"papers/{first}").status_code == 204
    seen = fake_ai(monkeypatch, settings, asked("How can a deadlock be prevented?", "deadlocks", marks=5))
    assert client.post(f"papers/{second}").status_code == 204
    assert "Unheard nonsense" in seen["messages"][0]["content"]  # so that topics keep their names
    out = client.get("papers").json()
    assert [(p["title"], len(p["questions"]), p["left_out"]) for p in out["papers"]] == [
        ("2025.pdf", 2, 2),
        ("2026.pdf", 1, 0),
    ]
    top, other = out["topics"]
    # Marks that are not printed as such on the page are not taken over, like the 5 inside of 15.
    assert (top["topic"], top["papers"], top["questions"], top["marks"], top["without_marks"]) == (
        "Deadlocks",
        2,
        2,
        5,
        1,
    )
    assert (top["found"]["resource_id"], top["found"]["page"]) == (book["id"], 85)
    assert (other["marks"], other["without_marks"], other["found"]) == (0, 1, None)

    client.delete(f"resources/{book['id']}")
    assert client.get("papers").json()["topics"][0]["found"] is None
    client.delete(f"papers/{first}")
    assert [p["resource_id"] for p in client.get("papers").json()["papers"]] == [second]
    assert client.get(f"resources/{first}").status_code == 200


def test_a_paper_without_questions_is_not_kept(client, book, settings, monkeypatch):
    assert client.post(f"papers/{book['id']}").status_code == 409  # no AI
    fake_ai(monkeypatch, settings, "I could not find any.")
    assert client.post(f"papers/{book['id']}").status_code == 422
    fake_ai(monkeypatch, settings, error="The AI provider is busy.")
    assert client.post(f"papers/{book['id']}").status_code == 502
    assert client.get("papers").json() == {"papers": [], "topics": []}


def test_the_demo_reads_a_paper(client, book, settings):
    settings(ai_provider="demo")
    assert client.post(f"papers/{book['id']}").status_code == 204
    assert client.get("papers").json()["papers"][0]["questions"]


def by_kind(monkeypatch, settings, choices, essays):
    settings(ai_provider="demo")
    calls = []

    def stream(system, messages, usage):
        calls.append(messages[0]["content"])
        usage.input_tokens = 10
        yield choices if len(calls) == 1 else essays

    monkeypatch.setattr(ai, "stream_answer", stream)
    return calls


def test_a_mixed_exam_only_counts_its_choices_as_evidence(client, book, settings, monkeypatch):
    calls = by_kind(monkeypatch, settings, line("One?") + line("Two?"), written())
    quiz = make(client, book, kind="mixed", count=3, written=1, time_limit=30, exam=EXAM)["quiz"]
    assert (quiz["kind"], quiz["question_count"]) == ("mixed", 3)
    assert "up to 2 questions" in calls[0] and "up to 1 questions" in calls[1] and "One?" in calls[1]
    assert client.get("usage").json()["ai_quizzes_today"] == 1
    draft = open_draft(client, quiz["id"])
    one, two, essay = draft["questions"]
    assert one["options"] and not essay["options"]
    done = finish(
        client,
        quiz["id"],
        draft,
        {"question_id": one["id"], "choice": one["options"].index("Hold and wait")},
        {"question_id": two["id"], "choice": two["options"].index("Paging")},
        {"question_id": essay["id"], "text": "mutual exclusion"},
    ).json()
    assert done["unmarked"] and done["score"] is None
    marks = {"question": "Q1", "points": [{"met": True}, {"met": True}]}
    fake_ai(monkeypatch, settings, json.dumps(marks))
    marked = client.post(f"attempts/{done['id']}/mark").json()
    # A third of 20 for each right answer, and 1 off for the wrong choice.
    assert marked["score"] == pytest.approx(2 * 20 / 3 - 1, abs=0.01)
    concepts = client.get("learning/mastery").json()["concepts"]
    assert sum(c["answered"] for c in concepts) == 2


def test_a_mixed_exam_that_comes_back_half(client, book, settings, monkeypatch):
    by_kind(monkeypatch, settings, line("One?"), "nothing")
    quiz = make(client, book, kind="mixed", count=3, written=1, time_limit=30, exam=EXAM)["quiz"]
    assert (quiz["kind"], quiz["question_count"]) == ("multiple_choice", 1)
    for bad in ({"written": 0}, {"written": 3}, {"kind": "multiple_choice", "written": 1}):
        body = {"resource_id": book["id"], "kind": "mixed", "count": 3, "written": 1, **bad}
        assert client.post("quizzes", json=body).status_code == 422
