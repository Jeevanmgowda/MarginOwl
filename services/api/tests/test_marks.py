from tests.conftest import new_subject, upload
from tests.pdfs import make_pdf


def test_bookmarks(client, book):
    url = f"resources/{book['id']}"
    for page in (9, 3, 3):
        assert client.put(f"{url}/bookmarks/{page}").status_code == 204
    assert client.get(f"{url}/marks").json()["bookmarks"] == [3, 9]
    for _ in range(2):
        assert client.delete(f"{url}/bookmarks/3").status_code == 204
    assert client.get(f"{url}/marks").json()["bookmarks"] == [9]
    assert client.put(f"{url}/bookmarks/101").status_code == 422
    assert client.put(f"{url}/bookmarks/0").status_code == 422


def test_highlights(client, book):
    url = f"resources/{book['id']}"
    late = {"page_number": 85, "start": 120, "quote": "processes"}
    early = {**late, "start": 30}  # the same word, earlier on the page
    first = client.post(f"{url}/highlights", json=late).json()
    assert client.post(f"{url}/highlights", json=late).json() == first  # a repeated request adds nothing
    client.post(f"{url}/highlights", json=early)
    saved = client.get(f"{url}/marks").json()["highlights"]
    assert [h["start"] for h in saved] == [30, 120]
    assert client.delete(f"highlights/{first['id']}").status_code == 204
    assert client.delete(f"highlights/{first['id']}").status_code == 404
    assert len(client.get(f"{url}/marks").json()["highlights"]) == 1
    assert client.post(f"{url}/highlights", json={**late, "page_number": 101}).status_code == 422
    assert client.post(f"{url}/highlights", json={**late, "quote": "  "}).status_code == 422


def test_search_finds_exact_words_across_lines(client, book):
    def search(q):
        return client.get(f"resources/{book['id']}/search", params={"q": q})

    hit = search("CIRCULAR   wait").json()
    assert hit["total_pages"] == 1 and hit["hits"][0]["page_number"] == 85
    assert hit["hits"][0]["match"] == "circular wait"
    # The PDF breaks this phrase over two lines.
    assert search("because each process is holding a resource").json()["total_pages"] == 1
    many = search("paging").json()
    assert many["total_pages"] > 40
    assert [h["page_number"] for h in many["hits"]] == sorted(h["page_number"] for h in many["hits"])
    assert search("photosynthesis").json() == {"total_pages": 0, "hits": []}
    for pattern in ("%%", "__", ".*"):  # searched for as typed, not as wildcards
        assert search(pattern).json()["total_pages"] == 0
    assert search("a").status_code == search("  a  ").status_code == 422


def test_search_reports_the_true_total(client, monkeypatch):
    monkeypatch.setattr("app.routes.MAX_HITS", 2)
    pdf = make_pdf([[f"Entropy never decreases, note {n}. More entropy."] for n in range(5)])
    rid = upload(client, new_subject(client), pdf).json()["id"]
    found = client.get(f"resources/{rid}/search", params={"q": "entropy"}).json()
    assert found["total_pages"] == 5 and len(found["hits"]) == 2 and found["hits"][0]["matches"] == 2
