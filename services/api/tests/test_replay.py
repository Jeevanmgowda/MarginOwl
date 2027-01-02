import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import update

from app.db import SessionLocal
from app.models import ReadingEvent
from tests.test_card_tools import add, review
from tests.test_quizzes import add_quiz, submit


def read(client, book, pages, seconds=90):
    for page in pages:
        body = {"page": page, "seconds": seconds}
        assert client.post(f"resources/{book['id']}/reading", json=body).status_code == 204


def test_a_week_is_counted_from_what_was_done(client, other_client, book):
    empty = client.get("progress/week").json()
    assert empty["is_now"] and set(empty["counts"].values()) == {0} and empty["concepts"] == []
    review(client, add(client, book["subject_id"])["id"])
    read(client, book, [1, 2, 2])
    submit(client, add_quiz(client, book, concepts=["Paging", "Locks"], ideas=[{0: "A wrong idea"}]), {0: 0, 1: 1})
    week = client.get("progress/week", params={"tz": "Asia/Kolkata"}).json()
    counts = week["counts"]
    assert (counts["reviews"], counts["cards_added"], counts["quizzes"]) == (1, 1, 1)
    assert (counts["answered"], counts["correct"], counts["reading_minutes"]) == (2, 1, 4)
    assert set(week["before"].values()) == {0}
    assert [(r["title"], r["pages"], r["minutes"]) for r in week["reading"]] == [("OS Textbook.pdf", 2, 4)]
    assert [(c["name"], c["correct"]) for c in week["concepts"]] == [("Paging", 0), ("Locks", 1)]
    assert [m["prompt"] for m in week["missed"]] == ["Question 0?"]
    assert [g["concept"] for g in week["mixups"]] == ["Paging"]
    assert set(other_client.get("progress/week").json()["counts"].values()) == {0}

    # A week later, all of this belongs to the week before.
    monday = datetime.fromisoformat(week["start"]).date()
    earlier = client.get("progress/week", params={"start": str(monday - timedelta(days=3))}).json()
    assert not earlier["is_now"] and earlier["end"] == str(monday - timedelta(days=1))
    assert earlier["counts"]["reviews"] == 0
    later = str(datetime.now(UTC).date() + timedelta(days=2))
    assert client.get("progress/week", params={"start": later}).status_code == 422


def test_reading_pace_is_used_once_enough_pages_were_read(client, book):
    client.put("me", json={"daily_minutes": 60})
    read(client, book, range(1, 20))
    read(client, book, [20], seconds=2)  # only leafed past
    assert not client.get("plan").json()["pace"]["pages_measured"]
    read(client, book, [21], seconds=100)
    plan = client.get("plan").json()
    assert (plan["pace"]["page_seconds"], plan["pace"]["pages_measured"]) == (90, True)
    by_chapter = {t["topic"]["chapter"]: t for d in plan["days"] for t in d["tasks"] if t["topic"]}
    topic = by_chapter["Chapter 7 Deadlocks"]["topic"]
    pages = topic["last_page"] - topic["first_page"] + 1
    # 90 seconds a page, and the quiz after it.
    assert by_chapter["Chapter 7 Deadlocks"]["minutes"] == min(60, -(-pages * 90 // 60) + 10)
    for bad in ({"page": 101, "seconds": 5}, {"page": 1, "seconds": 601}):
        assert client.post(f"resources/{book['id']}/reading", json=bad).status_code == 422


def test_reading_pages_again_does_not_slow_the_pace(client, book):
    client.put("me", json={"daily_minutes": 60})
    me = uuid.UUID(client.get("me").json()["id"])
    for days in (3, 0):
        read(client, book, range(1, 21), seconds=90)
        with SessionLocal() as db:
            mine = update(ReadingEvent).where(ReadingEvent.user_id == me)
            db.execute(mine.values(read_at=ReadingEvent.read_at - timedelta(days=days)))
            db.commit()
    assert client.get("plan").json()["pace"]["page_seconds"] == 90


def test_last_weeks_reading_is_not_in_this_week(client, book):
    read(client, book, [1])
    me = uuid.UUID(client.get("me").json()["id"])
    with SessionLocal() as db:
        db.execute(
            update(ReadingEvent)
            .where(ReadingEvent.user_id == me)
            .values(read_at=datetime.now(UTC) - timedelta(days=7), seconds=300)
        )
        db.commit()
    week = client.get("progress/week").json()
    assert (week["counts"]["reading_minutes"], week["before"]["reading_minutes"]) == (0, 5)
