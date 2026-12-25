import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app import scheduling
from app.db import SessionLocal
from app.models import Card
from tests.conftest import new_subject


def send(client, subject, text, save=True, **extra):
    data = text if isinstance(text, bytes) else text.encode()
    form = {"subject_id": subject, "save": save, **extra}
    return client.post("cards/import", data=form, files={"file": ("cards.csv", data, "text/csv")})


def review(client, card, rating=3, **extra):
    body = {"operation_id": str(uuid.uuid4()), "card_id": card, "rating": rating, **extra}
    r = client.post("reviews", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def add(client, subject, **extra):
    return client.post("cards", json={"subject_id": subject, "front": "Q", "back": "A", **extra}).json()


def test_a_preview_adds_nothing_and_an_import_can_be_repeated(client):
    subject = new_subject(client)
    deck = client.post("decks", json={"subject_id": subject, "name": "Exam"}).json()["id"]
    text = 'Question,Answer,Hint\nWhat is paging?,"Frames, and pages",memory\n\nA [[deadlock]] waits,,\nNo answer,,\n'
    preview = send(client, subject, text, save=False).json()
    assert (preview["saved"], preview["count"]) == (False, 2)
    assert preview["skipped"] == [{"row": 5, "reason": "Write an answer."}]
    assert client.get("cards").json() == []
    assert send(client, subject, text, deck_id=deck).json()["count"] == 2
    cards = {c["front"]: c for c in client.get("cards").json()}
    first = cards["What is paging?"]
    assert (first["back"], first["hint"], first["deck_id"], first["kind"]) == (
        "Frames, and pages",
        "memory",
        deck,
        "basic",
    )
    assert cards["A [[deadlock]] waits"]["kind"] == "cloze"
    assert client.get("reviews/due").json()["total"] == 2
    again = send(client, subject, text).json()
    assert again["count"] == 0 and len(again["skipped"]) == 3
    # Another subject may have the same question.
    assert send(client, new_subject(client, "Other"), text).json()["count"] == 2


@pytest.mark.parametrize(
    "data",
    [
        "Term;Definition\r\nHeap;A, tree\r\n".encode("utf-8-sig"),
        b"Heap\tA, tree\n",
        b'"Heap";"A, tree"\n',
        b'definition,term\n"A, tree",Heap\n',
    ],
)
def test_files_from_different_programs(client, data):
    assert send(client, new_subject(client), data).json()["first"][0]["back"] == "A, tree"
    assert client.get("cards").json()[0]["front"] == "Heap"


def test_letters_from_an_old_excel_file(client):
    send(client, new_subject(client), "Café?,Größe\n".encode("cp1252"))
    assert client.get("cards").json()[0]["front"] == "Café?"


def test_files_that_cannot_be_used(client):
    subject = new_subject(client)
    assert send(client, subject, "").status_code == 422
    assert send(client, subject, "front,back\n").status_code == 422
    assert send(client, subject, b"PK\x03\x04\x00\x00").status_code == 415
    assert send(client, subject, "a,b\n" * 2001).status_code == 422
    assert send(client, subject, b"x" * (2 * 1024 * 1024 + 1)).status_code == 413
    long = send(client, subject, f"{'x' * 2001},A\n").json()
    assert long["skipped"][0]["reason"] == "The question is longer than 2000 characters."


def test_import_stays_with_its_owner(client, other_client):
    subject = new_subject(client)
    assert send(other_client, subject, "Q,A\n").status_code == 404
    deck = client.post("decks", json={"subject_id": subject, "name": "Exam"}).json()["id"]
    assert send(other_client, new_subject(other_client), "Q,A\n", deck_id=deck).status_code == 404


def test_reviews_with_a_hint_do_not_count_as_recall(client):
    card = add(client, new_subject(client), hint="Think of trains")
    assert client.get("reviews/due").json()["cards"][0]["hint"] == "Think of trains"
    review(client, card["id"], 4)
    review(client, card["id"], 3, hint_used=True)
    assert client.get("progress").json()["recall_attempts"] == 0
    review(client, card["id"], 3)
    assert client.get("progress").json()["recall_attempts"] == 1
    past = client.get(f"cards/{card['id']}/reviews").json()
    assert [(e["rating"], e["hint_used"]) for e in past] == [(3, False), (3, True), (4, False)]
    assert datetime.fromisoformat(past[0]["due_at"]) > datetime.now(UTC)


def test_a_higher_target_brings_cards_back_sooner(client):
    due = {}
    subject = new_subject(client)
    for target in (0.8, 0.95):
        assert client.put("me", json={"recall_target": target}).json()["recall_target"] == target
        card = add(client, subject)["id"]
        due[target] = datetime.fromisoformat(review(client, card, 4)["due_at"])
        with SessionLocal() as db:
            assert db.get_one(Card, uuid.UUID(card)).due_at == due[target]
    assert due[0.95] < due[0.8]
    assert "0.80" in scheduling.scheduler_version(0.8)
    assert client.put("me", json={"recall_target": 0.99}).status_code == 422


def test_the_forecast_counts_days_of_the_student(client):
    subject = new_subject(client)
    now = datetime.now(UTC)
    with SessionLocal() as db:
        for days in (-3, 0, 1, 1, 40):
            card = db.get_one(Card, uuid.UUID(add(client, subject)["id"]))
            card.due_at = now + timedelta(days=days, seconds=-1)
        db.commit()
    forecast = client.get("reviews/forecast").json()
    counts = [d["cards"] for d in forecast["days"]]
    assert (len(counts), counts[0], sum(counts[:3]), forecast["later"]) == (14, 2, 4, 1)
    assert client.get("reviews/forecast?tz=Nowhere").status_code == 422
