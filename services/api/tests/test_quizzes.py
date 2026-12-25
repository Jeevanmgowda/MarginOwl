import json
import uuid
from concurrent.futures import ThreadPoolExecutor

from app.db import SessionLocal
from app.mastery import concept_key
from app.models import Quiz, QuizQuestion
from app.quizzes import _concept_ids, _save_traps
from tests.test_tutor import explain, fake_ai


def add_quiz(client, book, title="Deadlocks", concepts=("SECRET concept", "SECRET concept"), ideas=()):
    """One question for each concept, all with option 1 correct.

    `ideas` has the wrong ideas by option, per question. Written directly, so no AI provider is needed.
    """
    user_id = uuid.UUID(client.get("me").json()["id"])
    with SessionLocal() as db:
        quiz = Quiz(
            user_id=user_id,
            subject_id=uuid.UUID(book["subject_id"]),
            title=title,
            source_resource_id=uuid.UUID(book["id"]),
            source_title=book["title"],
        )
        db.add(quiz)
        db.flush()
        ids = _concept_ids(db, user_id, quiz.subject_id, list(concepts))
        questions = []
        for i, concept in enumerate(concepts):
            questions.append(
                QuizQuestion(
                    user_id=user_id,
                    quiz_id=quiz.id,
                    position=i,
                    prompt=f"Question {i}?",
                    options=["No", "Yes", "Maybe"],
                    correct_option=1,
                    concept=concept,
                    concept_id=ids.get(concept_key(concept)),
                    explanation="SECRET explanation",
                    source_page=85,
                    source_quote="SECRET quote",
                )
            )
        db.add_all(questions)
        db.flush()
        _save_traps(db, questions[: len(ideas)], list(ideas), {})
        db.commit()
        return str(quiz.id)


def submit(client, quiz_id, choices, operation_id=None):
    """`choices` maps a question's position to the option chosen."""
    questions = client.get(f"quizzes/{quiz_id}").json()["questions"]
    answers = [{"question_id": questions[i]["id"], "choice": c} for i, c in choices.items()]
    body = {"operation_id": operation_id or str(uuid.uuid4()), "answers": answers}
    return client.post(f"quizzes/{quiz_id}/attempts", json=body)


def line(front, source="P1", **extra):
    item = {"source": source, "concept": "Deadlock", "front": front, "back": "Hold and wait", "explanation": "Why."}
    return json.dumps({**item, "choices": ["Paging", "Caching"], **extra}) + "\n"


def make(client, book, **extra):
    r = client.post("quizzes", json={"resource_id": book["id"], **extra})
    assert r.status_code == 200, r.text
    return r.json()


def test_quiz_is_graded_and_keeps_its_source(client, book, settings):
    settings(ai_provider="demo")
    out = make(client, book, scope="page", page_number=85)
    quiz = out["quiz"]
    assert (out["covered"], quiz["question_count"], quiz["title"], quiz["attempts"]) == (True, 1, "Page 85", 0)
    first = submit(client, quiz["id"], {}).json()
    [result] = first["results"]
    assert (result["choice"], result["correct"], first["retake"]) == (None, False, False)
    assert result["source_page"] == 85 and "deadlock" in result["source_quote"].lower()
    second = submit(client, quiz["id"], {0: result["correct_option"]}).json()
    assert second["results"][0]["correct"] and second["retake"]
    assert client.get(f"attempts/{first['id']}").json()["results"] == first["results"]
    [listed] = client.get("quizzes").json()
    assert (listed["attempts"], listed["last_attempt_id"], listed["last_correct"]) == (2, second["id"], 1)


def test_answers_stay_hidden_until_the_quiz_is_submitted(client, book, monkeypatch, settings):
    quiz = add_quiz(client, book, ideas=[{0: "SECRET idea"}])
    fake_ai(monkeypatch, settings, line("Which?", explanation="SECRET", concept="SECRET", mistakes=["SECRET", ""]))
    made = client.post("quizzes", json={"resource_id": book["id"], "scope": "page", "page_number": 85})
    for r in (
        made,
        client.get("quizzes"),
        client.get(f"quizzes/{quiz}"),
        client.get("learning/mastery"),
        client.get("learning/misconceptions"),
    ):
        assert r.status_code == 200
        assert not any(word in r.text for word in ("SECRET", "correct_option", "explanation", "source_page"))
    assert "SECRET" in submit(client, quiz, {}).text


def test_wrong_right_and_unanswered_are_told_apart(client, book):
    quiz = add_quiz(client, book)
    results = submit(client, quiz, {0: 2}).json()["results"]
    assert [(r["choice"], r["correct"]) for r in results] == [(2, False), (None, False)]
    results = submit(client, quiz, {0: 1, 1: 0}).json()["results"]
    assert [(r["choice"], r["correct"]) for r in results] == [(1, True), (0, False)]


def test_a_repeated_submission_counts_once(client, book):
    quiz, other, op = add_quiz(client, book), add_quiz(client, book), str(uuid.uuid4())
    with ThreadPoolExecutor(4) as pool:
        replies = list(pool.map(lambda _: submit(client, quiz, {0: 1}, op), range(4)))
    assert {r.status_code for r in replies} == {200} and len({r.json()["id"] for r in replies}) == 1
    # Later answers under the same id must not change what was graded.
    assert submit(client, quiz, {0: 0}, op).json()["results"][0]["correct"]
    assert submit(client, other, {}, op).status_code == 409
    assert sorted(q["attempts"] for q in client.get("quizzes").json()) == [0, 1]


def test_answers_that_do_not_fit_the_quiz_save_nothing(client, book):
    quiz, other = add_quiz(client, book), add_quiz(client, book)
    mine = client.get(f"quizzes/{quiz}").json()["questions"][0]["id"]
    foreign = client.get(f"quizzes/{other}").json()["questions"][0]["id"]
    for answers in ([(foreign, 1)], [(mine, 3)], [(mine, -1)], [(mine, 1), (mine, 0)]):
        body = {"operation_id": str(uuid.uuid4())}
        body["answers"] = [{"question_id": q, "choice": c} for q, c in answers]
        assert client.post(f"quizzes/{quiz}/attempts", json=body).status_code == 422
    assert all(q["attempts"] == 0 for q in client.get("quizzes").json())


def test_invented_sources_repeats_and_bad_questions_are_dropped(client, book, monkeypatch, settings):
    add_quiz(client, book)
    reply = [
        line("Which condition holds?"),
        line("Invented source", source="P99"),
        line("question 0"),
        line("Which condition  holds"),
        line("No wrong options", choices=[]),
        line("Not a quiz question", kind="basic", choices=[]),
        line("Right twice", choices=["hold and  wait", "Paging"]),
        line("Broken maths", explanation="\frac{1}{2}"),
        line("Second good one", concept=""),
        line("Cut off")[:-12],
    ]
    seen = fake_ai(monkeypatch, settings, *reply)
    quiz = make(client, book, scope="page", page_number=85)["quiz"]
    questions = client.get(f"quizzes/{quiz['id']}").json()["questions"]
    assert [q["prompt"] for q in questions] == ["Which condition holds?", "Second good one"]
    assert "Question 0?" in seen["messages"][0]["content"].split("<existing_questions>")[1]
    results = submit(client, quiz["id"], {}).json()["results"]
    assert all(r["options"][r["correct_option"]] == "Hold and wait" for r in results)
    assert results[1]["concept"]  # falls back to the heading of the passage


def test_later_quizzes_reach_new_pages(client, book, settings):
    settings(ai_provider="demo")
    pages = []
    for _ in range(2):
        results = submit(client, make(client, book)["quiz"]["id"], {}).json()["results"]
        pages.append({r["source_page"] for r in results})
    assert len(pages[0]) > 3 and pages[1] and not pages[0] & pages[1]


def test_no_quiz_without_text_or_usable_questions(client, book, monkeypatch, settings):
    seen = fake_ai(monkeypatch, settings, "Sorry, I cannot.")
    assert make(client, book, scope="topic", topic="photosynthesis") == {"covered": False, "quiz": None}
    assert seen == {}
    assert make(client, book) == {"covered": True, "quiz": None}
    usage = client.get("usage").json()
    assert (usage["ai_quizzes_today"], usage["ai_responses_today"]) == (0, 1)
    assert client.get("quizzes").json() == []


def test_quizzes_have_their_own_limit(client, book, monkeypatch, settings):
    fake_ai(monkeypatch, settings, line("One?"))
    settings(daily_ai_quizzes=1, daily_ai_responses=1)
    make(client, book)
    r = client.post("quizzes", json={"resource_id": book["id"]})
    assert r.status_code == 429 and "1 quizzes" in r.json()["detail"]
    explain(client, book["id"], "Explain deadlocks")
    usage = client.get("usage").json()
    assert (usage["ai_quizzes_today"], usage["ai_responses_today"], usage["ai_cards_today"]) == (1, 1, 0)


def test_failed_quizzes_cannot_pass_both_limits(client, book, monkeypatch, settings):
    fake_ai(monkeypatch, settings, "Sorry, I cannot.")
    settings(daily_ai_quizzes=1, daily_ai_responses=1)
    counts = []
    for _ in range(2):
        assert make(client, book)["quiz"] is None
        usage = client.get("usage").json()
        counts.append((usage["ai_responses_today"], usage["ai_quizzes_today"]))
    assert counts == [(1, 0), (1, 1)]
    assert client.post("quizzes", json={"resource_id": book["id"]}).status_code == 429


def test_quizzes_need_a_provider_and_a_complete_request(client, book, settings):
    assert client.post("quizzes", json={"resource_id": book["id"]}).status_code == 409
    settings(ai_provider="demo")
    for bad in ({"scope": "topic"}, {"scope": "page"}, {"count": 16}):
        assert client.post("quizzes", json={"resource_id": book["id"], **bad}).status_code == 422


def test_a_quiz_outlives_its_document_and_deleting_it_removes_everything(client, book):
    quiz = add_quiz(client, book)
    attempt = submit(client, quiz, {0: 1}).json()["id"]
    client.delete(f"resources/{book['id']}")
    kept = client.get(f"attempts/{attempt}").json()
    assert (kept["source_resource_id"], kept["source_title"]) == (None, book["title"])
    assert client.delete(f"quizzes/{quiz}").status_code == 204
    assert client.get(f"attempts/{attempt}").status_code == 404
    assert client.get("quizzes").json() == []
