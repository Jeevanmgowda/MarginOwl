import re
import uuid

import pytest

from app.db import SessionLocal
from app.models import Misconception
from tests.test_mastery import move_back
from tests.test_quizzes import add_quiz, line, make, submit
from tests.test_tutor import fake_ai

IDEA = "A safe state means that nothing waits"


def listed(client):
    return client.get("learning/misconceptions").json()


def answer(client, book, *choices, hours=0, idea=IDEA, concept="A"):
    """A new quiz with one question per choice. Option 0 holds the wrong idea, 1 is right and 2 is just wrong."""
    quiz = add_quiz(client, book, concepts=[concept] * len(choices), ideas=[{0: idea}] * len(choices))
    attempt = submit(client, quiz, {i: c for i, c in enumerate(choices) if c is not None})
    move_back(attempt, hours)
    return quiz


def status(client):
    [m] = listed(client)
    return m["status"], m["chosen"], m["passed"]


def test_one_choice_is_a_suspicion_and_two_confirm_it(client, book):
    answer(client, book, 1, 2, None)
    assert listed(client) == []
    answer(client, book, 0)
    assert status(client) == ("suspected", 1, 0)
    answer(client, book, 0)
    assert status(client) == ("confirmed", 2, 0)


def test_two_questions_in_one_quiz_confirm(client, book):
    answer(client, book, 0, 0)
    assert status(client) == ("confirmed", 2, 0)


@pytest.mark.parametrize(("hours", "result"), [(23, "practicing"), (25, "verified")])
def test_it_is_resolved_by_two_checks_of_which_one_is_delayed(client, book, hours, result):
    answer(client, book, 0, 0, hours=hours + 1)
    answer(client, book, 1, hours=hours)
    assert status(client) == ("practicing", 2, 1)
    answer(client, book, 1)
    assert status(client) == (result, 2, 2)


def test_one_sitting_is_one_check_however_many_questions(client, book):
    answer(client, book, 0, 0, hours=48)
    answer(client, book, 1, 1, 1)
    [m] = listed(client)
    assert (m["status"], m["passed"], m["passed_delayed"]) == ("practicing", 1, True)


@pytest.mark.parametrize(("choices", "chosen"), [((1, 2), 1), ((1, 0), 2)])
def test_a_wrong_answer_starts_the_checks_again(client, book, choices, chosen):
    answer(client, book, 0, hours=80)
    answer(client, book, 1, hours=50)
    answer(client, book, *choices, hours=25)
    assert status(client)[1:] == (chosen, 0)


def test_choosing_it_again_reopens_a_resolved_one(client, book):
    answer(client, book, 0, hours=80)
    answer(client, book, 1, hours=50)
    answer(client, book, 1, hours=25)
    assert status(client) == ("verified", 1, 2)
    answer(client, book, 0)
    assert status(client) == ("confirmed", 2, 0)


def test_retakes_and_other_questions_prove_nothing(client, book):
    quiz = answer(client, book, 0, hours=80)
    for choice in (0, 1):
        submit(client, quiz, {0: choice})
    # A right answer to a question that does not offer the wrong idea is not a check.
    submit(client, add_quiz(client, book, concepts=["A"]), {0: 1})
    assert status(client) == ("suspected", 1, 0)
    [m] = listed(client)
    kinds = [e["kind"] for e in client.get(f"learning/misconceptions/{m['id']}").json()["evidence"]]
    assert kinds == ["repeat", "repeat", "first"]


def test_the_same_words_about_another_concept_stay_apart(client, book):
    answer(client, book, 0, concept="A")
    answer(client, book, 0, concept="B")
    assert [(m["concept"], m["chosen"]) for m in listed(client)] == [("A", 1), ("B", 1)]


def test_a_dismissal_lasts_and_can_be_undone(client, book):
    answer(client, book, 0)
    url = f"learning/misconceptions/{listed(client)[0]['id']}"
    assert client.put(url, json={"dismissed": True}).json()["status"] == "dismissed"
    answer(client, book, 0)
    assert status(client)[0] == "dismissed"
    assert client.put(url, json={"dismissed": False}).json()["status"] == "confirmed"


def test_deleting_the_quiz_removes_the_idea(client, book):
    quiz = answer(client, book, 0)
    [m] = listed(client)
    client.delete(f"quizzes/{quiz}")
    assert client.get(f"learning/misconceptions/{m['id']}").status_code == 404
    with SessionLocal() as db:
        assert db.get(Misconception, uuid.UUID(m["id"])) is None


def test_results_name_the_idea_only_for_the_option_that_holds_it(client, book):
    quiz = add_quiz(client, book, concepts=["A", "A"], ideas=[{0: IDEA}, {0: IDEA}])
    results = submit(client, quiz, {0: 0, 1: 2}).json()["results"]
    assert [(r["belief"], bool(r["misconception_id"])) for r in results] == [(IDEA, True), ("", False)]


def test_written_ideas_follow_their_options_through_the_shuffle(client, book, monkeypatch, settings):
    lines = [
        line(f"Question {i}?", back="Right", choices=["Alpha", "Beta"], mistakes=["Thinks alpha", "Thinks beta"])
        for i in range(8)
    ]
    fake_ai(monkeypatch, settings, *lines)
    quiz = make(client, book)["quiz"]["id"]
    questions = client.get(f"quizzes/{quiz}").json()["questions"]
    results = submit(client, quiz, {i: q["options"].index("Alpha") for i, q in enumerate(questions)}).json()["results"]
    assert {r["belief"] for r in results} == {"Thinks alpha"} and len(results) == 8
    assert status(client) == ("confirmed", 8, 0)


@pytest.mark.parametrize("mistakes", [["only one"], None, ["", None], ["x" * 301, ""], ["M7", ""]])
def test_unusable_ideas_cost_only_the_idea(client, book, monkeypatch, settings, mistakes):
    fake_ai(monkeypatch, settings, line("Which?", mistakes=mistakes))
    quiz = make(client, book)["quiz"]["id"]
    options = client.get(f"quizzes/{quiz}").json()["questions"][0]["options"]
    assert submit(client, quiz, {0: options.index("Paging")}).json()["results"][0]["belief"] == ""
    assert listed(client) == []


def test_a_label_counts_only_for_its_own_concept(client, book, monkeypatch, settings):
    answer(client, book, 0, concept="Deadlock")
    ours = line("Ours?", concept="deadlock", mistakes=["M1", ""])
    seen = fake_ai(monkeypatch, settings, ours, line("Other?", concept="Paging", mistakes=["M1", ""]))
    quiz = make(client, book)["quiz"]["id"]
    assert f"M1 (Deadlock): {IDEA}" in seen["messages"][0]["content"]
    questions = client.get(f"quizzes/{quiz}").json()["questions"]
    results = submit(client, quiz, {i: q["options"].index("Paging") for i, q in enumerate(questions)}).json()["results"]
    assert [r["belief"] for r in results] == [IDEA, ""]
    assert status(client) == ("confirmed", 2, 0)


def test_a_follow_up_keeps_only_questions_that_check_the_idea(client, book, monkeypatch, settings):
    answer(client, book, 0)
    [m] = listed(client)
    seen = fake_ai(
        monkeypatch,
        settings,
        line("Good?", concept="Something else", mistakes=["", "M1"]),
        line("None?", mistakes=["Another idea", ""]),
        line("Both?", mistakes=["M1", "M1"]),
    )
    made = client.post(f"learning/misconceptions/{m['id']}/quiz").json()["quiz"]
    # The title must not say which option to avoid.
    assert (made["title"], made["question_count"]) == ("A", 1)
    assert "follow-up check" in seen["messages"][0]["content"] and 'page="85"' in seen["messages"][0]["content"]
    [question] = client.get(f"quizzes/{made['id']}").json()["questions"]
    submit(client, made["id"], {0: question["options"].index("Caching")})
    assert status(client) == ("confirmed", 2, 0)


def test_no_follow_up_without_the_document(client, book, settings):
    settings(ai_provider="demo")
    answer(client, book, 0)
    client.delete(f"resources/{book['id']}")
    [m] = listed(client)
    assert m["source_resource_id"] is None
    assert client.post(f"learning/misconceptions/{m['id']}/quiz").status_code == 409


def test_an_idea_deleted_during_the_ai_call(client, book, monkeypatch, settings):
    from app import ai

    quiz = answer(client, book, 0)
    [m] = listed(client)

    def stream(system, messages, usage):
        client.delete(f"quizzes/{quiz}")
        yield line("Good?", mistakes=["M1", ""])

    settings(ai_provider="demo")
    monkeypatch.setattr(ai, "stream_answer", stream)
    r = client.post(f"learning/misconceptions/{m['id']}/quiz")
    assert r.status_code == 200, r.text
    assert listed(client) == []


def test_the_demo_can_run_the_whole_cycle(client, book, settings):
    settings(ai_provider="demo")
    quiz = make(client, book, scope="page", page_number=85)["quiz"]["id"]
    for expected in ("suspected", "confirmed"):
        questions = client.get(f"quizzes/{quiz}").json()["questions"]
        right = {
            i: next(o for o in q["options"] if not re.search(rf"\b{o}\b", q["prompt"])) for i, q in enumerate(questions)
        }
        for n in range(1, 3):  # one of the wrong options holds the idea
            picks = {i: [o for o in q["options"] if o != right[i]] for i, q in enumerate(questions)}
            choices = {i: questions[i]["options"].index(p[min(n, len(p)) - 1]) for i, p in picks.items()}
            if n == 1:
                results = submit(client, quiz, choices).json()["results"]
        if expected == "suspected" and not results[0]["belief"]:
            pytest.skip("the shuffle put the other wrong option first")
        assert status(client)[0] == expected
        quiz = client.post(f"learning/misconceptions/{listed(client)[0]['id']}/quiz").json()["quiz"]["id"]
