import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update

from app import scheduling
from app.db import SessionLocal
from app.models import Card, ReviewEvent
from tests.conftest import new_subject


def add_card(client, subject, **extra):
    r = client.post("cards", json={"subject_id": subject, "front": "What is a deadlock?", "back": "Stuck.", **extra})
    assert r.status_code == 201, r.text
    return r.json()


def test_card_keeps_its_source_after_the_document_is_deleted(client, book):
    source = {"source_resource_id": book["id"], "source_page": 85, "source_quote": "A deadlock is a situation"}
    card = add_card(client, book["subject_id"], **source)
    assert card["source_title"] == "OS Textbook.pdf"
    assert client.delete(f"resources/{book['id']}").status_code == 204
    assert client.get(f"resources/{book['id']}/file").status_code == 404
    [kept] = client.get("cards").json()
    assert (kept["source_resource_id"], kept["source_page"]) == (None, 85)


def test_card_validation(client, book):
    subject = book["subject_id"]
    bad = [{"front": "   "}, {"source_resource_id": book["id"], "source_page": 101}]
    for change in bad:
        body = {"subject_id": subject, "front": "Q", "back": "A", **change}
        assert client.post("cards", json=body).status_code == 422


def test_review_is_counted_once(client):
    card = add_card(client, new_subject(client))
    due = client.get("reviews/due").json()
    assert due["total"] == 1
    intervals = due["cards"][0]["next_intervals"]
    assert intervals["1"] < intervals["3"] < intervals["4"]

    body = {"operation_id": str(uuid.uuid4()), "card_id": card["id"], "rating": 3}
    with ThreadPoolExecutor(4) as pool:
        results = [r.json() for r in pool.map(lambda _: client.post("reviews", json=body), range(4))]
    assert sorted(r["duplicate"] for r in results) == [False, True, True, True]
    assert len({datetime.fromisoformat(r["due_at"]) for r in results}) == 1
    after = client.get("reviews/due").json()
    assert after["total"] == 0 and after["next_due_at"]
    assert client.get("progress").json()["total_reviews"] == 1


def test_operation_id_cannot_move_to_another_card(client):
    subject = new_subject(client)
    first, second = add_card(client, subject), add_card(client, subject)
    body = {"operation_id": str(uuid.uuid4()), "card_id": first["id"], "rating": 3}
    assert client.post("reviews", json=body).status_code == 200
    assert client.post("reviews", json={**body, "card_id": second["id"]}).status_code == 409


def test_invalid_rating(client):
    card = add_card(client, new_subject(client))
    for rating in (0, 5):
        body = {"operation_id": str(uuid.uuid4()), "card_id": card["id"], "rating": rating}
        assert client.post("reviews", json=body).status_code == 422


def test_replaying_events_reproduces_the_schedule(client):
    card_id = uuid.UUID(add_card(client, new_subject(client))["id"])
    for rating in (3, 3, 1, 4):
        client.post("reviews", json={"operation_id": str(uuid.uuid4()), "card_id": str(card_id), "rating": rating})
    with SessionLocal() as db:
        events = list(
            db.scalars(select(ReviewEvent).where(ReviewEvent.card_id == card_id).order_by(ReviewEvent.reviewed_at))
        )
        state = events[0].state_before
        for e in events:
            state, due = scheduling.review(state, e.rating, e.reviewed_at)
        card = db.get_one(Card, card_id)
        assert (state, due) == (card.fsrs_state, card.due_at)


def test_progress_uses_the_students_time_zone(client):
    card = add_card(client, new_subject(client))
    client.post("reviews", json={"operation_id": str(uuid.uuid4()), "card_id": card["id"], "rating": 3})
    # 20:00 UTC yesterday is already today in Kolkata.
    when = (datetime.now(UTC) - timedelta(days=1)).replace(hour=20, minute=0)
    with SessionLocal() as db:
        db.execute(update(ReviewEvent).where(ReviewEvent.card_id == uuid.UUID(card["id"])).values(reviewed_at=when))
        db.commit()
    by_day = {
        tz: {d["day"]: d["reviews"] for d in client.get("progress", params={"tz": tz}).json()["reviews_by_day"]}
        for tz in ("UTC", "Asia/Kolkata")
    }
    assert by_day["UTC"].get(when.date().isoformat()) == 1
    assert by_day["Asia/Kolkata"].get((when + timedelta(days=1)).date().isoformat(), 0) == 1
    assert client.get("progress", params={"tz": "Not/AZone"}).status_code == 422


def test_recall_counts_only_delayed_reviews(client):
    card = add_card(client, new_subject(client))
    for rating in (4, 3):  # Easy graduates the card, so only the second review tests delayed recall
        client.post("reviews", json={"operation_id": str(uuid.uuid4()), "card_id": card["id"], "rating": rating})
    progress = client.get("progress").json()
    assert (progress["recall_attempts"], progress["recall_successes"]) == (1, 1)


def review_events(card_id):
    with SessionLocal() as db:
        events = db.scalars(select(ReviewEvent).where(ReviewEvent.card_id == uuid.UUID(card_id)))
        card = db.get_one(Card, uuid.UUID(card_id))
        return sorted(events, key=lambda e: e.reviewed_at), card


def add_old_card(client):
    card = add_card(client, new_subject(client, uuid.uuid4().hex))
    with SessionLocal() as db:
        db.get_one(Card, uuid.UUID(card["id"])).created_at -= timedelta(days=30)
        db.commit()
    return card["id"]


def test_offline_reviews_give_the_same_schedule_in_any_order(client):
    hour = 3_600_000  # uneven gaps, because whole days would tip over with the time a request takes
    reviews = [(4, 487 * hour), (3, 218 * hour), (1, 62 * hour), (3, 0)]  # rating and age
    results = []
    for order in ([0, 1, 2, 3], [3, 0, 2, 1], [2, 3, 1, 0]):
        card = add_old_card(client)
        for i in order:
            rating, age = reviews[i]
            body = {"operation_id": str(uuid.uuid4()), "card_id": card, "rating": rating, "age_ms": age}
            sent = client.post("reviews", json=body)
            assert sent.status_code == 200, sent.text
            assert client.post("reviews", json=body).json()["duplicate"]
        events, row = review_events(card)
        assert datetime.fromisoformat(sent.json()["due_at"]) == row.due_at
        # Each review starts from the state the one before it left behind.
        assert all(a.state_after == b.state_before for a, b in zip(events, events[1:], strict=False))
        assert events[-1].state_after == row.fsrs_state
        recalls = [e.state_before["state"] for e in events]
        results.append(([e.rating for e in events], recalls, round(row.fsrs_state["stability"], 3)))
    assert results[0] == results[1] == results[2]
    assert results[0][0] == [4, 3, 1, 3]


def test_the_age_of_a_review_stays_within_the_life_of_the_card(client):
    card = add_card(client, new_subject(client))["id"]
    body = {"operation_id": str(uuid.uuid4()), "card_id": card, "rating": 3, "age_ms": 10**12}
    assert client.post("reviews", json=body).status_code == 200
    [event], row = review_events(card)
    assert event.reviewed_at == row.created_at
    assert client.post("reviews", json={**body, "age_ms": -1}).status_code == 422
