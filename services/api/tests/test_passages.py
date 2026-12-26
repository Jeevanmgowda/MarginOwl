from tests.conftest import new_subject
from tests.test_extension import connect

PAGE = {"source_url": "https://example.com/os#top:~:text=x", "source_title": "Deadlock basics"}


def test_a_passage_is_kept_once_with_its_page(client, book):
    extension, subject = connect(client), book["subject_id"]
    body = {"subject_id": subject, "text": "  Four conditions must hold.  ", **PAGE}
    first, again = extension.post("passages", json=body), extension.post("passages", json=body)
    assert first.status_code == 201 and first.json() == again.json()
    other = new_subject(client, "Other")
    client.post("passages", json={**body, "subject_id": other})
    [kept] = client.get(f"passages?subject_id={subject}").json()
    assert (kept["text"], kept["source_url"]) == ("Four conditions must hold.", "https://example.com/os#top")
    assert len(client.get("passages").json()) == 2
    assert client.delete(f"passages/{kept['id']}").status_code == 204
    assert client.get(f"passages?subject_id={subject}").json() == []


def test_only_web_pages_become_links(client, book):
    body = {"subject_id": book["subject_id"], "text": "Kept"}
    for bad in ("javascript:alert(1)", "file:///c:/x", "https://", "http://[bad"):
        assert client.post("passages", json={**body, "source_url": bad}).status_code == 422, bad
    assert client.post("passages", json={**body, "text": " "}).status_code == 422
    untitled = client.post("passages", json={**body, "source_url": "http://example.com"}).json()
    assert untitled["source_title"] == "http://example.com"


def test_a_selection_is_found_in_the_students_documents(client, book, other_client):
    extension = connect(client)
    # The chapter number belongs to the web page.
    text = "Chapter 2: a deadlock leaves a set of processes blocked, each holding a resource."
    found = extension.post("extension/search", json={"text": text}).json()
    assert (found["documents"], found["status"]) == (1, "strong")
    assert found["passages"][0]["page_number"] == 85 and found["passages"][0]["resource_id"] == book["id"]
    assert all(len(p["quote"]) <= 330 for p in found["passages"]) and len(found["passages"]) <= 5
    assert client.get("usage").json()["ai_responses_today"] == 0
    # Many other pages have the word "time", and say nothing about this.
    text = "Four conditions must hold at the same time for a deadlock."
    found = extension.post("extension/search", json={"text": text}).json()
    assert [p["page_number"] for p in found["passages"]] == [85]
    nothing = extension.post("extension/search", json={"text": "Photosynthesis in chloroplasts"}).json()
    assert (nothing["status"], nothing["passages"]) == ("none", [])
    assert connect(other_client).post("extension/search", json={"text": text}).json() == {
        "documents": 0,
        "status": "none",
        "passages": [],
    }
