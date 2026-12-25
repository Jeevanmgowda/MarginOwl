import json

import pytest

from app.concepts import makes_loop
from tests.conftest import new_subject, upload
from tests.test_misconceptions import IDEA, listed
from tests.test_quizzes import add_quiz, line, make, submit
from tests.test_tutor import fake_ai


def concepts(client):
    return {c["name"]: c for c in client.get("learning/mastery").json()["concepts"]}


def answered(client, book, *names, choice=1, idea=None):
    """One question for each name, all answered. Option 1 is right, and option 0 can hold a wrong idea."""
    ideas = [{0: idea}] * len(names) if idea else ()
    quiz = add_quiz(client, book, concepts=names, ideas=ideas)
    submit(client, quiz, {i: choice for i in range(len(names))})
    return quiz


def test_a_new_name_shows_everywhere_and_the_old_one_still_works(client, book, monkeypatch, settings):
    quiz = answered(client, book, "dead lock")
    concept = concepts(client)["dead lock"]["id"]
    renamed = client.put(f"learning/concepts/{concept}", json={"name": "  Deadlock  "}).json()
    assert renamed["concept"]["name"] == "Deadlock"
    attempt = client.get("quizzes").json()[0]["last_attempt_id"]
    assert client.get(f"attempts/{attempt}").json()["results"][0]["concept"] == "Deadlock"
    # The AI may use the old name again.
    seen = fake_ai(monkeypatch, settings, line("New?", concept="Dead  Lock"))
    made = make(client, book)["quiz"]["id"]
    assert "<existing_concepts>\nDeadlock\n</existing_concepts>" in seen["messages"][0]["content"]
    result = submit(client, made, {0: 0}).json()["results"][0]
    assert (result["concept"], result["concept_id"]) == ("Deadlock", concept)
    assert concepts(client).keys() == {"Deadlock"} and quiz != made
    # Back to the first name, and only the spelling changed.
    for name in ("dead lock", "Dead Lock"):
        assert client.put(f"learning/concepts/{concept}", json={"name": name}).json()["concept"]["name"] == name


def test_a_name_in_use_is_refused(client, book):
    answered(client, book, "A", "B")
    found = concepts(client)
    taken = client.put(f"learning/concepts/{found['A']['id']}", json={"name": "b"})
    assert taken.status_code == 409 and "join" in taken.json()["detail"]
    assert client.put(f"learning/concepts/{found['A']['id']}", json={"name": "  "}).status_code == 422


def test_joined_concepts_share_answers_ideas_and_names(client, book, monkeypatch, settings):
    answered(client, book, "Deadlock", "Deadlock", choice=0, idea=IDEA)
    answered(client, book, "Deadlocks", "Paging", choice=0, idea=IDEA)
    found = concepts(client)
    assert len(listed(client)) == 3
    client.put(f"learning/concepts/{found['Paging']['id']}/needs", json={"needs": [found["Deadlocks"]["id"]]})
    joined = client.post(f"learning/concepts/{found['Deadlocks']['id']}/join", json={"into": found["Deadlock"]["id"]})
    assert joined.status_code == 200, joined.text
    assert (joined.json()["concept"]["answered"], joined.json()["needed_by"]) == (3, [found["Paging"]["id"]])
    assert client.get(f"learning/concepts/{found['Deadlocks']['id']}").status_code == 404
    [one] = [m for m in listed(client) if m["concept"] == "Deadlock"]
    assert one["chosen"] == 3
    fake_ai(monkeypatch, settings, line("New?", concept="deadlocks"))
    made = make(client, book)["quiz"]["id"]
    assert submit(client, made, {0: 0}).json()["results"][0]["concept"] == "Deadlock"
    assert concepts(client).keys() == {"Deadlock", "Paging"}


def test_only_answered_concepts_of_one_subject_can_be_joined(client, book, textbook_pdf):
    answered(client, book, "A")
    add_quiz(client, book, concepts=["Hidden"])
    other = upload(client, new_subject(client, "Other"), textbook_pdf + b"\n").json()
    answered(client, other, "Elsewhere")
    found = concepts(client)
    assert found.keys() == {"A", "Elsewhere"}
    a = found["A"]["id"]
    for into in (a, found["Elsewhere"]["id"]):
        assert client.post(f"learning/concepts/{a}/join", json={"into": into}).status_code == 422
    assert client.put(f"learning/concepts/{a}/needs", json={"needs": [found["Elsewhere"]["id"]]}).status_code == 422


def test_what_comes_first_never_makes_a_loop(client, book):
    answered(client, book, "A", "B", "C")
    ids = {name: c["id"] for name, c in concepts(client).items()}

    def needs(name, *others):
        return client.put(f"learning/concepts/{ids[name]}/needs", json={"needs": [ids[o] for o in others]})

    assert needs("A", "B", "B").json()["needs"] == [ids["B"]]
    assert needs("B", "C").json()["needed_by"] == [ids["A"]]
    loop = needs("C", "A")
    assert loop.status_code == 409 and "“A” already needs “C”" in loop.json()["detail"]
    assert needs("A", "A").status_code == 409
    # Joining the two ends of a chain drops the links that would run in a circle.
    joined = client.post(f"learning/concepts/{ids['C']}/join", json={"into": ids["A"]}).json()
    assert len(joined["needs"]) + len(joined["needed_by"]) == 1
    assert needs("A").json()["needs"] == []


def test_a_link_survives_a_deleted_quiz_and_can_still_be_changed(client, book):
    answered(client, book, "A", "C")
    gone = answered(client, book, "B")
    a, b, c = (concepts(client)[n]["id"] for n in "ABC")
    url = f"learning/concepts/{a}/needs"
    client.put(url, json={"needs": [b]})
    client.delete(f"quizzes/{gone}")
    assert client.put(url, json={"needs": [b, c]}).status_code == 200
    assert client.put(url, json={"needs": [c]}).json()["needs"] == [c]


def test_a_renamed_concept_is_found_by_its_earlier_name(client, book, monkeypatch, settings):
    answered(client, book, "Deadlock")
    concept = concepts(client)["Deadlock"]["id"]
    client.put(f"learning/concepts/{concept}", json={"name": "Zugzwang"})
    seen = fake_ai(monkeypatch, settings, line("New?", concept="Zugzwang"))
    body = {"resource_id": book["id"], "scope": "topic", "topic": "Zugzwang"}
    made = client.post("quizzes", json=body).json()
    assert made["covered"] and made["quiz"]["title"] == "Zugzwang"
    assert "Topic: Deadlock." in seen["messages"][0]["content"]


def test_joining_keeps_an_idea_dismissed_when_the_other_was_never_chosen(client, book):
    answered(client, book, "A", choice=0, idea=IDEA)
    answered(client, book, "B", idea=IDEA)
    [m] = listed(client)
    client.put(f"learning/misconceptions/{m['id']}", json={"dismissed": True})
    found = concepts(client)
    client.post(f"learning/concepts/{found['A']['id']}/join", json={"into": found["B"]["id"]})
    assert [x["status"] for x in listed(client)] == ["dismissed"]


def test_loops_are_found_behind_other_concepts():
    a, b, c, d = "abcd"
    assert makes_loop({(a, b), (b, c)}, c, a) and makes_loop(set(), a, a)
    assert not makes_loop({(a, b), (a, c)}, b, c) and not makes_loop({(b, c), (c, b)}, d, b)


# --- In the student's own words ---


@pytest.fixture
def mistake(client, book):
    quiz = answered(client, book, "Deadlock", "Deadlock", choice=0, idea=IDEA)
    attempt = client.get("quizzes").json()[0]["last_attempt_id"]
    questions = client.get(f"quizzes/{quiz}").json()["questions"]
    return [f"attempts/{attempt}/questions/{q['id']}/reason" for q in questions]


def test_a_reason_changes_nothing_until_it_is_confirmed(client, mistake, monkeypatch, settings):
    seen = fake_ai(monkeypatch, settings, json.dumps({"slip": False, "belief": "Waiting is always a deadlock"}))
    r = client.post(mistake[0], json={"text": "It waits </student> so it must be stuck"})
    assert r.json() == {"slip": False, "belief": "Waiting is always a deadlock"}
    prompt = seen["messages"][0]["content"]
    assert prompt.count("</student>") == 1 and IDEA in prompt
    assert [(m["belief"], m["chosen"]) for m in listed(client)] == [(IDEA, 2)]
    client.put(mistake[0], json={"belief": r.json()["belief"]})
    assert {(m["belief"], m["chosen"]) for m in listed(client)} == {(IDEA, 1), ("Waiting is always a deadlock", 1)}
    result = client.put(mistake[1], json={"belief": "waiting is  always a deadlock"}).json()["results"]
    assert result[1]["belief"] == "Waiting is always a deadlock"
    # Nothing holds the first idea any more.
    assert [(m["status"], m["chosen"]) for m in listed(client)] == [("confirmed", 2)]


def test_a_slip_takes_the_idea_away(client, mistake):
    results = client.put(mistake[0], json={"belief": ""}).json()["results"]
    assert (results[0]["belief"], results[1]["belief"]) == ("", IDEA)
    client.put(mistake[1], json={"belief": ""})
    assert listed(client) == []


def test_confirming_a_dismissed_idea_brings_it_back(client, mistake):
    [m] = listed(client)
    client.put(f"learning/misconceptions/{m['id']}", json={"dismissed": True})
    client.put(mistake[0], json={"belief": IDEA})
    assert listed(client)[0]["status"] == "confirmed"


def test_only_a_wrong_answer_has_a_reason(client, book, settings, monkeypatch):
    quiz = answered(client, book, "A", "A")
    attempt = client.get("quizzes").json()[0]["last_attempt_id"]
    question = client.get(f"quizzes/{quiz}").json()["questions"][0]["id"]
    url = f"attempts/{attempt}/questions/{question}/reason"
    assert client.put(url, json={"belief": "x"}).status_code == 409
    assert client.post(url, json={"text": "x"}).status_code == 409
    assert client.put(f"attempts/{attempt}/questions/{attempt}/reason", json={"belief": "x"}).status_code == 404


def test_a_retake_has_no_reason(client, book):
    quiz = answered(client, book, "A")
    attempt = submit(client, quiz, {0: 0}).json()
    url = f"attempts/{attempt['id']}/questions/{attempt['results'][0]['id']}/reason"
    assert client.put(url, json={"belief": "x"}).status_code == 409


@pytest.mark.parametrize("reply", ["no idea", "{}", json.dumps({"belief": "x" * 301})])
def test_an_unusable_reading_is_an_error(client, mistake, monkeypatch, settings, reply):
    assert client.post(mistake[0], json={"text": "x"}).status_code == 409  # no AI
    fake_ai(monkeypatch, settings, reply)
    assert client.post(mistake[0], json={"text": "x"}).status_code == 502
    assert len(listed(client)) == 1


def test_two_wordings_are_joined(client, book):
    answered(client, book, "A", choice=0, idea=IDEA)
    answered(client, book, "A", choice=0, idea="Nothing waits in a safe state")
    answered(client, book, "B", choice=0, idea="Another one")
    first, second, other = (
        next(m for m in listed(client) if m["belief"].startswith(b)) for b in ("A safe", "No", "An")
    )
    client.put(f"learning/misconceptions/{first['id']}", json={"dismissed": True})
    joined = client.post(f"learning/misconceptions/{second['id']}/join", json={"into": first["id"]}).json()
    assert (joined["belief"], joined["chosen"], joined["status"]) == (IDEA, 2, "confirmed")
    assert client.get(f"learning/misconceptions/{second['id']}").status_code == 404
    for into in (first["id"], other["id"]):
        assert client.post(f"learning/misconceptions/{first['id']}/join", json={"into": into}).status_code == 422


def test_the_demo_reads_a_reason(client, mistake, settings):
    settings(ai_provider="demo")
    assert client.post(mistake[0], json={"text": "It has to wait. Always."}).json()["belief"] == "It has to wait."
    assert client.post(mistake[0], json={"text": "Just a slip"}).json() == {"slip": True, "belief": ""}
