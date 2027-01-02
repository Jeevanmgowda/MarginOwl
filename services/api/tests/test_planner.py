import json
import uuid
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import update

from app.db import SessionLocal
from app.models import Card, Profile, Quiz, QuizAttempt, QuizQuestion
from app.planner import Pace, Topic, build, measure_pace, schedule
from app.schemas import PlanTopicOut
from tests.test_mastery import move_back
from tests.test_quizzes import add_quiz, make, submit

TODAY = date(2027, 3, 1)
DEADLOCKS = "Chapter 7 Deadlocks"


def day(n):
    return TODAY + timedelta(days=n)


def topic(name="A", exam=None, ready=0, kind="test", gap=0.5, **choices):
    fields = {
        "resource_id": uuid.UUID(int=1),
        "resource_title": "Book",
        "subject_id": uuid.UUID(int=2),
        "subject": "OS",
    }
    out = PlanTopicOut(
        **fields,
        chapter=name,
        first_page=1,
        last_page=9,
        exam_date=day(exam) if exam is not None else None,
        **choices,
    )
    return Topic(out, kind=kind, ready=out.moved_to or day(ready), gap=gap)


def fill(topics, cards=None, minutes=30, used=0, quizzes=(5, 5), pace=Pace()):  # noqa: B008
    for t in topics:
        t.pace = pace
    plan = schedule(topics, Counter(cards or {}), TODAY, lambda d: minutes, used, quizzes, pace)
    for d in plan.days:
        assert sum(t.minutes for t in d.tasks) + d.used <= max(d.minutes, d.used), d
    return plan


def names(plan, n=0):
    return [t.topic.chapter if t.topic else f"{t.cards} cards" for t in plan.days[n].tasks]


def left(plan):
    return [(x.topic.chapter, x.reason) for x in plan.left_out]


@pytest.mark.parametrize("minutes", [0, 5, 6, 9, 10, 11, 25, 30, 47, 240])
@pytest.mark.parametrize("backlog", [0, 1, 7, 1000])
@pytest.mark.parametrize("pace", [Pace(), Pace(7, 1), Pace(119, 5), Pace(23, 3)])
def test_no_day_goes_over_its_minutes(minutes, backlog, pace):
    topics = [topic(f"T{i}", exam=i, kind=["test", "study", "check", "read"][i % 4]) for i in range(1, 25)]
    fill(topics, {TODAY: backlog, day(3): backlog}, minutes, pace=pace)
    fill(topics, {TODAY: backlog}, minutes, used=8, pace=pace)


def test_cards_leave_half_the_day_and_take_back_what_is_unused():
    assert names(fill([topic()], {TODAY: 500})) == ["40 cards", "A"]
    assert names(fill([], {TODAY: 500})) == ["60 cards"]
    assert names(fill([topic(ready=1)], {TODAY: 500})) == ["60 cards"]


@pytest.mark.parametrize("kind", ["test", "study", "check", "read"])
def test_a_short_day_with_cards_still_has_room_for_a_topic(kind):
    for backlog in (1, 500):
        plan = fill([topic(kind=kind)], {TODAY: backlog}, minutes=10)
        assert [t.kind for t in plan.days[0].tasks] == ["review", kind]
    [quiz] = fill([topic()], minutes=7).days[0].tasks
    assert (quiz.minutes, quiz.questions) == (6, 3)


def test_cards_that_do_not_fit_move_to_the_next_day():
    plan = fill([], {TODAY: 70, day(1): 5})
    assert [names(plan, n) for n in range(3)] == [["60 cards"], ["15 cards"], []]


def test_the_larger_need_comes_first():
    weak, strong = topic("Weak", gap=0.8), topic("Strong", gap=0.2)
    assert names(fill([strong, weak])) == ["Weak", "Strong"]
    soon, late = topic("Soon", exam=3), topic("Late", exam=25)
    assert names(fill([late, soon])) == ["Soon", "Late"]
    low, high = topic("Low", importance="low"), topic("High", importance="high")
    assert names(fill([low, high])) == ["High", "Low"]
    assert names(fill([topic("First"), topic("Second")])) == ["First", "Second"]


def test_a_weak_topic_comes_before_the_ones_that_build_on_it():
    base, middle, top, other = topic("Base", gap=0.3), topic("Middle", gap=0.4), topic("Top", gap=0.9), topic("Other")
    top.after, middle.after = [middle], [base]
    assert names(fill([top, other, middle, base], minutes=60)) == ["Base", "Middle", "Top", "Other"]
    # Two chapters can build on each other. Both are still planned.
    base.after = [top]
    assert sorted(names(fill([top, other, middle, base], minutes=60))) == ["Base", "Middle", "Other", "Top"]


def test_a_topic_moved_to_a_day_still_comes_first():
    base, top = topic("Base"), topic("Top", moved_to=TODAY)
    top.after = [base]
    assert names(fill([base, top], minutes=60)) == ["Top", "Base"]


def test_nothing_is_planned_on_or_after_the_exam():
    plan = fill([topic("Past", exam=-1), topic("Today", exam=0), topic("Tomorrow", exam=1)], minutes=240)
    assert names(plan) == ["Tomorrow"]
    assert left(plan) == [("Past", "exam_passed"), ("Today", "exam_passed")]


def test_what_does_not_fit_before_the_exam_is_named():
    plan = fill([topic(f"T{i}", exam=2) for i in range(5)], minutes=20)
    assert [names(plan, n) for n in range(3)] == [["T0", "T1"], ["T2", "T3"], []]
    assert left(plan) == [("T4", "no_room")] and plan.left_out[0].minutes == 10
    # Without an exam nothing is lost. It only comes later.
    plan = fill([topic(f"T{i}") for i in range(20)], minutes=20)
    assert [reason for _, reason in left(plan)] == ["later"] * 6


def test_topics_are_named_when_they_come_after_the_days_shown():
    plan = fill([topic(f"T{i}", exam=20) for i in range(20)], minutes=20)
    assert left(plan) == [(f"T{i}", "later") for i in range(14, 20)]
    assert left(fill([topic("Moved", moved_to=day(30))])) == [("Moved", "later")]


def test_a_moved_topic_takes_its_day_first():
    moved = topic("Moved", moved_to=day(2), gap=0.1)
    plan = fill([topic("A", ready=2, gap=0.9), moved], minutes=10)
    assert names(plan, 2) == ["Moved"] and names(plan, 3) == ["A"]
    assert left(fill([topic("M", exam=2, moved_to=day(2))])) == [("M", "moved_past_exam")]


def test_studied_topics_that_are_not_due_before_the_exam_are_no_problem():
    plan = fill([topic("Known", exam=2, ready=5)])
    assert left(plan) == []


def test_the_quiz_limit_spreads_topics_over_days():
    plan = fill([topic(f"T{i}") for i in range(4)], minutes=240, quizzes=(1, 2))
    assert [names(plan, n) for n in range(3)] == [["T0"], ["T1", "T2"], ["T3"]]
    reading = fill([topic(f"T{i}", kind="read") for i in range(4)], minutes=240, quizzes=(0, 0))
    assert len(names(reading)) == 4


def test_the_quiz_limit_is_named_when_more_time_would_not_help():
    plan = fill([topic(f"T{i}", exam=2) for i in range(12)], minutes=240)
    assert left(plan) == [("T10", "quiz_limit"), ("T11", "quiz_limit")]


def test_a_quiz_already_made_keeps_its_length():
    made = topic()
    made.quiz_id, made.quiz_questions = uuid.uuid4(), 10
    plan = fill([made], {TODAY: 500}, minutes=20)
    assert [(t.kind, t.minutes) for t in plan.days[0].tasks] == [("test", 20)]


def test_a_day_off():
    plan = schedule([topic()], Counter({TODAY: 9}), TODAY, lambda d: 0 if d == TODAY else 30, 0, (5, 5))
    assert names(plan) == [] and names(plan, 1) == ["9 cards", "A"]


# --- With stored data ---


@pytest.fixture
def plan(client, book, settings):
    settings(ai_provider="demo")
    client.put("me", json={"daily_minutes": 60})
    return lambda: client.get("plan").json()


def tasks(plan, n=0):
    return {t["topic"]["chapter"] if t["topic"] else "cards": t for t in plan["days"][n]["tasks"]}


def anywhere(plan):
    return {c: t for n in range(7) for c, t in tasks(plan, n).items()}


def change(client, book, chapter=DEADLOCKS, **choices):
    r = client.put("plan/topics", json={"resource_id": book["id"], "chapter": chapter, **choices})
    assert r.status_code == 204, r.text


def test_there_is_no_plan_without_minutes(client, book):
    assert client.get("plan").json()["days"] == []
    assert client.get("plan?tz=Nowhere").status_code == 422


def test_chapters_are_topics_and_untested_ones_get_a_quiz(plan):
    first = plan()
    assert first == plan()
    found = [t for n in range(7) for t in tasks(first, n).values()]
    assert len(found) == 6 and {t["kind"] for t in found} == {"test"}
    deadlock = next(t["topic"] for t in found if t["topic"]["chapter"] == DEADLOCKS)
    assert (deadlock["first_page"], deadlock["last_page"]) == (85, 100)
    assert len(first["days"]) == 7


def test_finishing_a_quiz_uses_up_time_and_does_not_refill_the_day(client, book, plan):
    before = plan()["days"][0]
    submit(client, add_quiz(client, book, concepts=["A"] * 5), {i: 1 for i in range(5)})
    after = plan()["days"][0]
    assert (before["used"], after["used"]) == (0, 10)
    assert sum(t["minutes"] for t in after["tasks"]) <= 50
    assert DEADLOCKS not in tasks(plan())


def test_wrong_answers_lead_to_studying_again_and_right_ones_to_rest(client, book, plan):
    quiz = add_quiz(client, book, concepts=["A"] * 4)
    move_back(submit(client, quiz, {i: 0 for i in range(4)}), 30)
    task = tasks(plan())[DEADLOCKS]
    assert (task["kind"], task["minutes"], task["topic"]["correct"], task["topic"]["answered"]) == ("study", 25, 0, 4)
    client.delete(f"quizzes/{quiz}")
    move_back(submit(client, add_quiz(client, book, concepts=["A"] * 4), {i: 1 for i in range(4)}), 80)
    assert anywhere(plan())[DEADLOCKS]["kind"] == "test"  # known, but not checked after a delay yet
    move_back(submit(client, add_quiz(client, book, concepts=["A"]), {0: 1}), 30)
    assert DEADLOCKS not in anywhere(plan())


def test_a_mix_up_is_checked_after_a_day_and_never_named(client, book, plan):
    quiz = add_quiz(client, book, concepts=["Hidden concept"], ideas=[{0: "SECRET idea"}])
    attempt = submit(client, quiz, {0: 0})
    assert DEADLOCKS not in tasks(plan())
    move_back(attempt, 25)
    task = tasks(plan())[DEADLOCKS]
    assert (task["kind"], task["misconception_id"] is not None) == ("check", True)
    assert "SECRET" not in json.dumps(plan()) and "Hidden" not in json.dumps(plan())


def test_a_quiz_that_was_not_taken_is_offered_again(client, book, plan):
    quiz = add_quiz(client, book)
    assert tasks(plan())[DEADLOCKS]["quiz_id"] == quiz
    submit(client, quiz, {0: 1})
    assert all(quiz not in json.dumps(d) for d in plan()["days"])


def test_a_quiz_longer_than_a_day_does_not_block_its_topic(client, book, plan):
    client.put("me", json={"daily_minutes": 10})
    add_quiz(client, book, concepts=["A"] * 6)
    assert anywhere(plan())[DEADLOCKS]["quiz_id"] is None


def test_a_follow_up_that_was_not_taken_is_offered_again(client, book, plan):
    idea = {0: "A wrong idea"}
    move_back(submit(client, add_quiz(client, book, concepts=["A"], ideas=[idea]), {0: 0}), 25)
    add_quiz(client, book, concepts=["A", "A"], ideas=[idea])  # only one of its questions checks the idea
    assert tasks(plan())[DEADLOCKS]["quiz_id"] is None
    follow_up = add_quiz(client, book, concepts=["A", "A"], ideas=[idea, idea])
    assert tasks(plan())[DEADLOCKS]["quiz_id"] == follow_up


def test_used_time_counts_reading_but_not_skipped_questions(client, book, plan):
    move_back(submit(client, add_quiz(client, book, concepts=["A"] * 4), {i: 0 for i in range(4)}), 30)
    assert tasks(plan())[DEADLOCKS]["kind"] == "study"
    submit(client, add_quiz(client, book, concepts=["A"] * 5), {0: 1, 1: 1})
    assert plan()["days"][0]["used"] == 15 + 4


def test_todays_quiz_limit_counts_quizzes_already_made(client, book, settings, plan):
    settings(daily_ai_quizzes=1)
    assert len(tasks(plan())) == 1
    make(client, book, scope="page", page_number=1)
    assert list(tasks(plan())) == [next(t["topic"]["chapter"] for t in tasks(plan()).values() if t["quiz_id"])]


def test_without_ai_topics_are_read_and_marked_done(client, book, settings, plan):
    settings(ai_provider="none")
    today = plan()["days"][0]["day"]
    chapter, task = next(iter(tasks(plan()).items()))
    assert task["kind"] == "read"
    change(client, book, chapter, done_on=today)
    after = plan()
    assert after["days"][0]["used"] == 25 and chapter not in anywhere(after)
    client.put(f"plan/days/{today}", json={"minutes": 10})
    assert plan()["days"][0]["used"] == 10
    assert client.get("learning/mastery").json()["concepts"] == []  # reading is no evidence
    change(client, book, chapter)
    assert chapter in tasks(plan())


def test_choices_about_topics(client, book, plan):
    target = plan()["days"][4]["day"]
    change(client, book, moved_to=target)
    assert DEADLOCKS in tasks(plan(), 4)
    change(client, book, moved_to="2020-01-01")
    assert anywhere(plan())[DEADLOCKS]["topic"]["moved_to"] is None
    change(client, book, importance="skip")
    assert [(x["topic"]["chapter"], x["reason"]) for x in plan()["left_out"]] == [(DEADLOCKS, "skipped")]
    missing = {"resource_id": book["id"], "chapter": "No such chapter"}
    assert client.put("plan/topics", json=missing).status_code == 404
    assert client.put("plan/topics", json={**missing, "importance": "urgent"}).status_code == 422


def test_minutes_of_one_day(client, plan):
    today = plan()["days"][0]["day"]
    client.put(f"plan/days/{today}", json={"minutes": 0})
    assert plan()["days"][0]["tasks"] == [] and plan()["days"][1]["minutes"] == 60
    client.put(f"plan/days/{today}", json={"minutes": None})
    assert plan()["days"][0]["minutes"] == 60
    assert client.put(f"plan/days/{today}", json={"minutes": 1441}).status_code == 422


def test_days_follow_the_students_clock(client, book, plan):
    card = client.post("cards", json={"subject_id": book["subject_id"], "front": "Q", "back": "A"}).json()["id"]
    now = datetime(2027, 3, 1, 20, tzinfo=UTC)  # already 2 March in India
    with SessionLocal() as db:
        db.execute(update(Card).where(Card.id == uuid.UUID(card)).values(due_at=now + timedelta(hours=1)))
        user = db.get(Profile, uuid.UUID(client.get("me").json()["id"]))
        for zone, first in (("UTC", date(2027, 3, 1)), ("Asia/Kolkata", date(2027, 3, 2))):
            days = build(db, user, ZoneInfo(zone), now).days
            assert days[0].day == first
            # It is due later today, so it cannot be reviewed yet.
            assert [any(t.kind == "review" for t in d.tasks) for d in days[:2]] == [False, True]


def test_minutes_that_repeat_every_week(client, plan):
    days = [d["day"] for d in plan()["days"]]
    client.put(f"plan/days/{days[2]}", json={"minutes": 45})
    client.put(f"plan/days/{days[2]}", json={"minutes": 15, "every_week": True})
    changed = plan()["days"]
    assert [(d["minutes"], d["usual"]) for d in changed[1:4]] == [(60, 60), (15, 15), (60, 60)]
    # One day can still be different from its week.
    client.put(f"plan/days/{days[2]}", json={"minutes": 90})
    assert (plan()["days"][2]["minutes"], plan()["days"][2]["usual"]) == (90, 15)
    client.put(f"plan/days/{days[2]}", json={"minutes": None})
    assert plan()["days"][2]["minutes"] == 15
    client.put(f"plan/days/{days[2]}", json={"minutes": None, "every_week": True})
    assert plan()["days"][2]["minutes"] == 60


def test_the_students_own_pace_is_used_once_there_is_enough(client, book, plan):
    assert plan()["pace"] == {
        "card_seconds": 30,
        "question_minutes": 2,
        "cards_measured": False,
        "questions_measured": False,
        "page_seconds": 0,
        "pages_measured": False,
    }
    card = client.post("cards", json={"subject_id": book["subject_id"], "front": "Q", "back": "A"}).json()["id"]
    for seconds in [10] * 20 + [900] * 10:  # a phone call in the middle does not matter
        body = {"operation_id": str(uuid.uuid4()), "card_id": card, "rating": 3, "duration_ms": seconds * 1000}
        client.post("reviews", json=body)
    for _ in range(5):
        attempt = submit(client, add_quiz(client, book), {0: 1, 1: 1}).json()["id"]
        with SessionLocal() as db:
            row = db.get_one(QuizAttempt, uuid.UUID(attempt))
            row.started_at = row.submitted_at - timedelta(minutes=5)
            db.commit()
    pace = plan()["pace"]
    assert (pace["card_seconds"], pace["question_minutes"]) == (10, 3)
    assert pace["cards_measured"] and pace["questions_measured"]
    assert plan()["shortest"] == 9
    # Written answers take longer, and say nothing about the quizzes that the plan makes.
    with SessionLocal() as db:
        db.execute(update(Quiz).values(kind="written"))
        db.commit()
    assert not plan()["pace"]["questions_measured"]


def test_pace_ignores_quizzes_without_answers(client, book, plan):
    for _ in range(6):
        submit(client, add_quiz(client, book), {})
    with SessionLocal() as db:
        assert not measure_pace(db, uuid.UUID(client.get("me").json()["id"])).questions_measured


def test_concepts_that_come_first_put_their_chapter_first(client, book, plan):
    quiz = add_quiz(client, book, concepts=["Deadlock"])
    move_back(submit(client, quiz, {0: 0}), 30)
    other = add_quiz(client, book, concepts=["Paging"])
    with SessionLocal() as db:
        db.execute(update(QuizQuestion).where(QuizQuestion.quiz_id == uuid.UUID(other)).values(source_page=1))
        db.commit()
    move_back(submit(client, other, {0: 1}), 30)
    ids = {c["name"]: c["id"] for c in client.get("learning/mastery").json()["concepts"]}
    client.put(f"learning/concepts/{ids['Deadlock']}/needs", json={"needs": [ids["Paging"]]})
    order = list(tasks(plan()))
    first = anywhere(plan())
    [paging] = [c for c, t in first.items() if t["topic"]["first_page"] == 1]
    assert order.index(paging) == order.index(DEADLOCKS) - 1
    assert first[paging]["topic"]["first_for"] == [DEADLOCKS]
