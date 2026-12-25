import json
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.suggestions import WrittenCard, parse_items
from tests.conftest import new_subject
from tests.test_tutor import explain, fake_ai


def add(client, subject, **extra):
    return client.post("cards", json={"subject_id": subject, "front": "Q", "back": "A", **extra})


def new_deck(client, subject, name="Exam"):
    r = client.post("decks", json={"subject_id": subject, "name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def suggest(client, book, **extra):
    r = client.post("cards/suggestions", json={"resource_id": book["id"], **extra})
    assert r.status_code == 200, r.text
    return r.json()


def line(front, source="P1", **extra):
    return (
        json.dumps({"source": source, "kind": "basic", "front": front, "back": "deadlock conditions", **extra}) + "\n"
    )


def test_decks_group_cards_and_deleting_one_keeps_them(client):
    subject, other = new_subject(client), new_subject(client, "Databases")
    deck = new_deck(client, subject)
    assert client.post("decks", json={"subject_id": subject, "name": "Exam"}).status_code == 409
    assert client.put(f"decks/{new_deck(client, subject, 'Lab')}", json={"name": "Exam"}).status_code == 409
    card = add(client, subject, deck_id=deck).json()
    add(client, subject)
    assert add(client, other, deck_id=deck).status_code == 422
    [exam, _] = client.get("decks").json()
    assert (exam["card_count"], exam["due_count"]) == (1, 1)
    due = client.get("reviews/due", params={"deck_id": deck}).json()
    assert (due["total"], due["cards"][0]["id"]) == (1, card["id"])

    edit = {"kind": "basic", "front": "New", "back": "A", "hint": "", "choices": [], "deck_id": deck}
    assert client.put(f"cards/{card['id']}", json=edit).json()["deck_id"] == deck
    # Leaving out a field must fail, not quietly move the card or change its type.
    for name in ("kind", "hint", "choices", "deck_id"):
        partial = {k: v for k, v in edit.items() if k != name}
        assert client.put(f"cards/{card['id']}", json=partial).status_code == 422
    assert client.delete(f"decks/{deck}").status_code == 204
    kept = client.get("cards").json()
    assert len(kept) == 2 and all(c["deck_id"] is None for c in kept)


@pytest.mark.parametrize(
    "card,ok",
    [
        ({"kind": "cloze", "front": "A [[deadlock]] blocks.", "back": ""}, True),
        ({"kind": "cloze", "front": "No blank"}, False),
        ({"kind": "cloze", "front": "Empty [[ ]] blank"}, False),
        ({"kind": "basic", "back": "  "}, False),
        ({"kind": "multiple_choice", "choices": ["B", "C"]}, True),
        ({"kind": "multiple_choice"}, False),
        ({"kind": "multiple_choice", "choices": ["B", " a "]}, False),
        ({"kind": "basic", "choices": ["B"]}, False),
        ({"kind": "image"}, False),
        *(({"kind": k}, True) for k in ("reverse", "formula", "code", "comparison", "application", "explanation")),
    ],
)
def test_card_types(client, card, ok):
    r = add(client, new_subject(client), **card)
    assert r.status_code == (201 if ok else 422), r.text


def test_suggestions_wait_for_approval_and_are_approved_once(client, book, settings):
    settings(ai_provider="demo")
    deck = new_deck(client, book["subject_id"])
    out = suggest(client, book, scope="page", page_number=85, deck_id=deck)
    [card] = out["suggestions"]
    assert (card["source_page"], card["deck_id"], card["kind"]) == (85, deck, "cloze")
    assert "deadlock" in card["source_quote"].lower()
    assert client.get("cards").json() == [] and client.get("reviews/due").json()["total"] == 0
    assert client.get("cards/suggestions").json() == [card]

    # The student may edit the text, but the source always comes from the stored suggestion.
    body = {"subject_id": card["subject_id"], "front": "What is a deadlock?", "back": "Stuck.", "source_page": 3}
    body |= {"suggestion_id": card["id"], "deck_id": deck}
    with ThreadPoolExecutor(3) as pool:
        codes = [r.status_code for r in pool.map(lambda _: client.post("cards", json=body), range(3))]
    assert sorted(codes) == [201, 404, 404]
    [saved] = client.get("cards").json()
    assert (saved["front"], saved["source_page"], saved["deck_id"]) == ("What is a deadlock?", 85, deck)
    assert saved["source_quote"] == card["source_quote"]
    assert client.get("cards/suggestions").json() == []


def test_rejected_suggestion_is_gone(client, book, settings):
    settings(ai_provider="demo")
    [card] = suggest(client, book, scope="topic", topic="deadlocks", count=1)["suggestions"]
    assert card["source_page"] == 85
    assert client.delete(f"cards/suggestions/{card['id']}").status_code == 204
    assert client.get("cards/suggestions").json() == []


def test_invented_sources_repeats_and_bad_cards_are_dropped(client, book, monkeypatch, settings):
    add(client, book["subject_id"], front="What is a  Deadlock")
    reply = [
        "Here you go:\n```json\n",
        line("Which conditions must hold?"),
        line("Invented source", source="P99"),
        line("what is a deadlock?"),
        line("Which conditions must hold"),
        line("No blank here", kind="cloze"),
        line("Broken maths \frac{1}{2}"),
        line("Good maths $\\frac{1}{2}$"),
        line("Cut off")[:-12],
        "\n\n*This answer was cut off at the length limit.*",
    ]
    seen = fake_ai(monkeypatch, settings, *reply)
    out = suggest(client, book, scope="page", page_number=85)
    assert [c["front"] for c in out["suggestions"]] == ["Which conditions must hold?", "Good maths $\\frac{1}{2}$"]
    assert {c["source_page"] for c in out["suggestions"]} == {85}
    assert "What is a Deadlock" in seen["messages"][0]["content"].split("<existing_cards>")[1]
    usage = client.get("usage").json()
    assert (usage["ai_cards_today"], usage["ai_responses_today"]) == (2, 0)


def test_parsing_accepts_a_spread_out_array():
    text = "[\n" + json.dumps(json.loads(line("One")), indent=2) + ",\n" + line("Two") + "]"
    assert [c.front for c in parse_items(text, WrittenCard)] == ["One", "Two"]


def test_whole_document_reaches_new_pages_each_time(client, book, settings):
    settings(ai_provider="demo")
    pages = [{c["source_page"] for c in suggest(client, book)["suggestions"]} for _ in range(2)]
    assert len(pages[0]) > 3 and pages[1] and not pages[0] & pages[1]
    chapter = suggest(client, book, scope="chapter", page_number=90)["suggestions"]
    assert chapter and all(c["source_page"] >= 85 for c in chapter)


def test_absent_topic_uses_no_ai(client, book, monkeypatch, settings):
    seen = fake_ai(monkeypatch, settings, "should never be called")
    assert suggest(client, book, scope="topic", topic="photosynthesis") == {"covered": False, "suggestions": []}
    assert suggest(client, book, scope="page", page_number=5000)["covered"] is False
    assert seen == {} and client.get("usage").json()["ai_cards_today"] == 0


def test_cards_and_answers_have_separate_limits(client, book, monkeypatch, settings):
    fake_ai(monkeypatch, settings, "nothing useful", error="The AI provider is busy. Try again in a minute.")
    settings(daily_ai_cards=5, daily_ai_responses=1)
    body = {"resource_id": book["id"], "count": 5}
    r = client.post("cards/suggestions", json=body)
    assert (r.status_code, r.json()["detail"][:23]) == (502, "The AI provider is busy")
    r = client.post("cards/suggestions", json=body)
    assert r.status_code == 429 and "4 more" in r.json()["detail"]
    explain(client, book["id"], "Explain deadlocks")
    ask = {"resource_id": book["id"], "question": "Explain deadlocks"}
    assert client.post("tutor/explain", json=ask).status_code == 429
    assert client.post("cards/suggestions", json={**body, "count": 4}).status_code == 502


def test_suggestions_need_a_provider_and_a_complete_request(client, book, settings):
    assert client.post("cards/suggestions", json={"resource_id": book["id"]}).status_code == 409
    settings(ai_provider="demo")
    for bad in ({"scope": "topic"}, {"scope": "page"}, {"count": 21}):
        assert client.post("cards/suggestions", json={"resource_id": book["id"], **bad}).status_code == 422
    other_deck = new_deck(client, new_subject(client, f"Other {uuid.uuid4()}"))
    r = client.post("cards/suggestions", json={"resource_id": book["id"], "deck_id": other_deck})
    assert r.status_code == 422
