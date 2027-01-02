"""The optional second search index. Everything runs against a stand-in for Qdrant, and also against a real server when
TEST_QDRANT_URL names a disposable one."""

import hashlib
import json
import math
import os
import re
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import openai
import pytest
from sqlalchemy import func, select, text, update

from app import ai, ingest, qdrant, retrieval, vector_index, vectors
from app.config import Settings, get_settings
from app.db import SessionLocal
from app.models import IndexJob, MessageCitation, Resource, ResourceChunk
from app.vectors import Scope, nearest
from tests.conftest import new_subject, upload
from tests.pdfs import make_pdf
from tests.test_evaluation import EVALS, evaluate

LIVE = os.environ.get("TEST_QDRANT_URL")
WORDS = ["paging", "frames", "deadlock", "scheduling", "inode", "mitosis", "osmosis", "normalisation"]
PAGES = [["Chapter 1 Memory", "Paging uses frames."], ["Chapter 2 Locks", "A deadlock blocks processes."]]


def embed(texts):
    """Made-up vectors in which texts that share these words are close."""
    out = []
    for t in texts:
        vector = [0.0] * 1536
        for i, word in enumerate(WORDS):
            vector[i] = float(t.lower().count(word))
        vector[len(WORDS)] = 0.2
        out.append(vector)
    return out


class StandIn:
    """Behaves like the few parts of Qdrant that are used here. `log` keeps the searches it was asked."""

    def __init__(self):
        self.data: dict[str, dict[str, dict]] = {}
        self.log: list[dict] = []
        self.broken = False
        self.before_upsert = None
        self.extra: list[str] = []

    @staticmethod
    def fits(point, where):
        def one(c):
            if "has_id" in c:
                return point["id"] in c["has_id"]
            value, match = point["payload"][c["key"]], c["match"]
            return value in match["any"] if "any" in match else value == match["value"]

        return all(map(one, where.get("must", []))) and not any(map(one, where.get("must_not", [])))

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.broken:
            raise httpx.ConnectError("refused", request=request)
        body = json.loads(request.content) if request.content else {}
        path = request.url.path.split("/")[1:]
        result: object = True
        if path == ["collections"]:
            result = {"collections": [{"name": n} for n in self.data]}
        else:
            name, rest = path[1], "/".join(path[2:])
            if request.method == "PUT" and not rest:
                self.data[name] = {}
            elif request.method == "DELETE":
                self.data.pop(name)
            elif name not in self.data:
                return httpx.Response(404, json={"status": {"error": "no such collection"}})
            points = self.data.get(name, {})
            if rest == "index":
                result = {"status": "completed"}
            elif rest == "points":
                if self.before_upsert:
                    hook, self.before_upsert = self.before_upsert, None
                    hook()
                points.update({p["id"]: p for p in body["points"]})
                result = {"status": "completed"}
            elif rest == "points/delete":
                for key in [k for k, p in points.items() if self.fits(p, body["filter"])]:
                    del points[key]
                result = {"status": "completed"}
            elif rest == "points/count":
                result = {"count": sum(self.fits(p, body["filter"]) for p in points.values())}
            elif rest == "points/scroll":
                result = {"points": list(points.values()), "next_page_offset": None}
            elif rest == "points/query":
                self.log.append(body)

                def score(p):
                    dot = sum(a * b for a, b in zip(p["vector"], body["query"], strict=True))
                    return dot / (math.hypot(*p["vector"]) * math.hypot(*body["query"]))

                found = sorted((p for p in points.values() if self.fits(p, body["filter"])), key=score, reverse=True)
                result = {"points": [{"id": i} for i in [*self.extra, *(p["id"] for p in found[: body["limit"]])]]}
        return httpx.Response(200, json={"result": result})


@pytest.fixture(params=["stand-in", pytest.param("live", marks=pytest.mark.skipif(not LIVE, reason="TEST_QDRANT_URL"))])
def index(request, settings, monkeypatch):
    """Qdrant mode, with an own prefix. Gives the stand-in, or nothing for a real server."""
    with SessionLocal() as db:  # work that other tests left is not what is tested here
        db.execute(update(IndexJob).values(attempts=99))
        db.commit()
    prefix = f"test_{uuid.uuid4().hex[:8]}"
    model = f"made-up-{prefix}"  # passages of other tests do not have it
    settings(embedding_model=model, embedding_api_key="x", vector_backend="qdrant", qdrant_prefix=prefix)
    monkeypatch.setattr(ai, "_embed", embed)
    monkeypatch.setattr(qdrant, "_down_until", 0.0)
    fake = None
    if request.param == "live":
        settings(qdrant_url=LIVE)
    else:
        fake = StandIn()
        client = httpx.Client(base_url="http://qdrant.test", transport=httpx.MockTransport(fake))
        settings(qdrant_url="http://127.0.0.1:1")
        monkeypatch.setattr(qdrant, "_client", lambda *_: client)
    yield fake
    if request.param == "live":
        for name in qdrant.collections():
            qdrant.drop(name)
    with SessionLocal() as db:
        db.execute(text("delete from index_jobs"))
        db.commit()


@pytest.fixture
def standin(index):
    if index is None:
        pytest.skip("only the stand-in can misbehave")
    return index


def me(client):
    return uuid.UUID(client.get("me").json()["id"])


def add(client, subject=None, pages=PAGES, name="notes.pdf"):
    r = upload(client, subject or new_subject(client, uuid.uuid4().hex), make_pdf(pages), name)
    assert r.status_code == 201, r.text
    return uuid.UUID(r.json()["id"])


def read_again(resource):
    with SessionLocal() as db:
        db.execute(update(Resource).where(Resource.id == resource).values(status="queued"))
        db.commit()
    ingest.process(resource)


def drain():
    while vector_index.drain():
        pass


def look(client, *resources, only=(), word="deadlock", limit=20):
    """The passages found, and whether the second index was used."""
    with SessionLocal() as db:
        scope = Scope(me(client), tuple(resources), only)
        try:
            return [c for c, _ in vectors._qdrant(db, scope, embed([word])[0], limit)], "used"
        except vectors.Fallback as reason:
            return [c for c, _ in nearest(db, scope, embed([word])[0], limit)], str(reason)


def chunks(resource):
    with SessionLocal() as db:
        return list(
            db.scalars(
                select(ResourceChunk.id).where(ResourceChunk.resource_id == resource).order_by(ResourceChunk.position)
            )
        )


def job(resource):
    with SessionLocal() as db:
        return db.get(IndexJob, resource)


def later(seconds=10_000):
    """Pretends that time has passed for every job."""
    with SessionLocal() as db:
        back = timedelta(seconds=seconds)
        db.execute(
            update(IndexJob).values(
                next_try_at=IndexJob.next_try_at - back,
                lease_until=IndexJob.lease_until - back,
                purged_at=IndexJob.purged_at - back,
            )
        )
        db.commit()


# --- Results ---


def test_both_indexes_give_the_same_answer(client, index, settings):
    book = add(client)
    drain()
    found, how = look(client, book)
    assert how == "used" and found == list(reversed(chunks(book)))
    with SessionLocal() as db:
        scope, vector = Scope(me(client), (book,)), embed(["deadlock frames"])[0]
        second = nearest(db, scope, vector, 20)
        settings(vector_backend="pgvector")
        first = nearest(db, scope, vector, 20)
    assert [c for c, _ in first] == [c for c, _ in second]
    assert all(abs(a - b) < 1e-9 for (_, a), (_, b) in zip(first, second, strict=True))


def test_similarity_is_measured_the_same_way(client, index, settings):
    """A cut-off of 0.35 has to mean the same in both modes."""
    book = add(client)
    drain()
    for backend in ("pgvector", "qdrant"):
        settings(vector_backend=backend)
        with SessionLocal() as db:
            near = retrieval.retrieve(db, me(client), [book], "deadlock")
            far = retrieval.retrieve(db, me(client), [book], "osmosis")
        assert near.status == "strong" and near.passages[0].page_number == 2, backend
        assert far.status == "none", backend


def test_two_students_with_the_same_document(client, other_client, index):
    mine, theirs = add(client), add(other_client)
    drain()
    found, how = look(client, mine)
    assert how == "used" and set(found) == set(chunks(mine))
    # Naming somebody else's document finds nothing, in either index.
    assert look(client, theirs)[0] == []
    assert set(look(client, mine, theirs)[0]) == set(chunks(mine))


def test_a_search_stays_in_its_documents_and_chapter(client, index):
    first, second = add(client), add(client, pages=[["Chapter 1 Other", "Another deadlock."]])
    drain()
    assert set(look(client, second)[0]) == set(chunks(second)) and look(client, second)[1] == "used"
    only = (ResourceChunk.chapter == "Chapter 1 Memory",)
    assert look(client, first, second, only=only) == ([chunks(first)[0]], "used")
    assert look(client, first, only=(ResourceChunk.chapter == "No such",)) == ([], "used")


def test_an_empty_scope_asks_nobody(client, standin):
    add(client)
    drain()
    with SessionLocal() as db:
        assert nearest(db, Scope(me(client), ()), embed(["deadlock"])[0], 20) == []
    assert qdrant.search(me(client), [], None, [0.0], 5) == [] and standin.log == []


def test_every_search_names_its_student(client, standin):
    book = add(client)
    drain()
    look(client, book)
    look(client, book, only=(ResourceChunk.page_number == 1,))
    for asked in standin.log:
        keys = {c.get("key") for c in asked["filter"]["must"]}
        assert {"user_id", "resource_id"} <= keys
    assert any("has_id" in c for c in standin.log[-1]["filter"]["must"])


def test_forged_and_repeated_ids_are_dropped(client, other_client, standin):
    mine, theirs = add(client), add(other_client)
    drain()
    standin.extra = [str(c) for c in chunks(theirs)] + [str(uuid.uuid4())]
    found, how = look(client, mine)
    assert how == "dropped" and set(found) == set(chunks(mine))
    standin.extra = [str(chunks(mine)[0])] * 3
    found, how = look(client, mine)
    assert how == "used" and len(found) == len(set(found))


def test_nothing_but_numbers_leaves_the_database(client, standin):
    add(client)
    drain()
    [points] = standin.data.values()
    for p in points.values():
        assert set(p) == {"id", "vector", "payload"} and set(p["payload"]) == {"user_id", "resource_id", "generation"}


# --- Keeping up ---


def test_a_new_document_is_searched_in_postgres_until_it_is_copied(client, index):
    book = add(client)
    found, how = look(client, book)
    assert how == "stale" and set(found) == set(chunks(book))
    drain()
    assert look(client, book)[1] == "used"


def test_reading_a_document_again_replaces_its_vectors(client, index):
    book = add(client)
    drain()
    before = chunks(book)
    read_again(book)
    assert look(client, book)[1] == "stale"
    drain()
    after = chunks(book)
    assert set(before).isdisjoint(after) and qdrant.count(book) == len(after)
    assert look(client, book) == (list(reversed(after)), "used")


def test_running_twice_or_late_changes_nothing(client, index):
    book = add(client)
    drain()
    for _ in range(2):
        with SessionLocal() as db:
            db.execute(update(IndexJob).values(done_generation=None, next_try_at=func.now()))
            db.commit()
        drain()
    assert qdrant.count(book) == len(chunks(book)) and look(client, book)[1] == "used"


@pytest.mark.parametrize("what", ["resource", "subject", "account"])
def test_deleting_removes_the_vectors(client, index, what):
    subject = new_subject(client)
    book = add(client, subject)
    drain()
    assert qdrant.count(book) == 2
    if what == "account":
        email = client.get("me").json()["email"]
        assert client.request("DELETE", "me", json={"email": email}).status_code == 204
    else:
        path = f"subjects/{subject}" if what == "subject" else f"resources/{book}"
        assert client.delete(path).status_code == 204
    assert job(book) is not None
    drain()
    assert qdrant.count(book) == 0
    assert job(book) is not None  # a second look comes one lease later
    later()
    drain()
    assert job(book) is None


def test_deleted_text_is_gone_during_an_outage_too(client, standin):
    book, other = add(client), add(client, pages=[["Nothing but osmosis here."]])
    drain()
    standin.broken = True
    client.delete(f"resources/{book}")
    assert look(client, book, other)[0] == chunks(other)
    drain()
    failed = job(book)
    assert failed.attempts == 1 and failed.lease is None and vector_index.status()["removals that failed so far"] == 1
    standin.broken = False
    assert vector_index.drain() == 0  # it waits before it tries again
    later()
    drain()
    assert qdrant.count(book) == 0


def test_removing_never_gives_up_but_adding_does(client, standin):
    kept, gone = add(client), add(client, pages=[["Nothing but osmosis here."]])
    drain()
    client.delete(f"resources/{gone}")
    with SessionLocal() as db:
        db.execute(update(IndexJob).values(attempts=99, next_try_at=func.now()))
        db.execute(update(IndexJob).where(IndexJob.resource_id == kept).values(done_generation=None))
        db.commit()
    drain()
    assert qdrant.count(gone) == 0 and vector_index.status()["given up"] == 1


def test_a_late_copy_cannot_bring_back_a_deleted_document(client, standin):
    """The worst order: the text is read, the document is deleted and removed, and only then the copy arrives."""
    book = add(client)

    def delete_and_purge():
        client.delete(f"resources/{book}")
        later()  # the slow worker lost its lease long ago
        for _ in range(3):
            assert vector_index.work() in ("removed", None)
            later()

    standin.before_upsert = delete_and_purge
    vector_index.work()
    for _ in range(3):
        later()
        drain()
    assert qdrant.count(book) == 0 and job(book) is None


def test_a_change_during_the_copy_is_copied_again(client, standin):
    book = add(client)
    standin.before_upsert = lambda: read_again(book)
    assert vector_index.work() == "changed"
    assert look(client, book)[1] == "stale"
    drain()
    assert look(client, book) == (list(reversed(chunks(book))), "used") and qdrant.count(book) == 2


def test_a_crash_leaves_a_job_that_others_take_over(client, standin, monkeypatch):
    book = add(client)

    def crash(*_):
        raise KeyboardInterrupt

    with monkeypatch.context() as m:
        m.setattr(qdrant, "prune", crash)
        with pytest.raises(KeyboardInterrupt):
            vector_index.work()
    assert job(book).sent and vector_index.work() is None  # still leased
    later()
    drain()
    assert look(client, book)[1] == "used"


def test_documents_that_never_left_leave_no_trace(client):
    book = add(client)
    assert job(book) is not None and not job(book).sent
    client.delete(f"resources/{book}")
    assert job(book) is None


def test_removals_go_on_after_switching_back(client, index, settings):
    book, kept = add(client), add(client, pages=[["Nothing but osmosis here."]])
    drain()
    settings(vector_backend="pgvector")
    read_again(kept)
    client.delete(f"resources/{book}")
    drain()
    assert qdrant.count(book) == 0
    assert job(kept).done_generation != job(kept).generation  # nothing new is copied in this mode


def test_a_new_model_gets_its_own_collection(client, index, settings):
    book = add(client)
    drain()
    old = qdrant.collection()
    settings(embedding_model="another")
    assert qdrant.collection() != old and look(client, book)[1] == "stale"
    with SessionLocal() as db:
        db.execute(update(ResourceChunk).values(embedding_model="another"))
        db.commit()
    drain()
    assert look(client, book)[1] == "used" and len(qdrant.collections()) == 2
    client.delete(f"resources/{book}")
    drain()
    assert qdrant.count(book, old) == 0 and qdrant.count(book) == 0


def test_answers_keep_their_sources_after_the_document_is_gone(client, index):
    subject = new_subject(client)
    asked, book = add(client, subject, pages=[["Nothing but osmosis here."]]), add(client, subject, name="b.pdf")
    drain()
    client.post("tutor/explain", json={"resource_id": str(asked), "question": "Explain deadlock", "scope": "subject"})
    with SessionLocal() as db:
        kept = select(func.count()).where(MessageCitation.resource_title == "b.pdf")
        before = db.scalar(kept)
        assert before
    client.delete(f"resources/{book}")
    drain()
    with SessionLocal() as db:
        assert db.scalar(kept) == before


# --- When Qdrant fails ---


def test_an_outage_is_not_noticed(client, standin, caplog):
    book = add(client)
    drain()
    standin.broken = True
    found, how = look(client, book)
    assert how == "unavailable" and set(found) == set(chunks(book))
    standin.broken = False
    assert look(client, book)[1] == "unavailable"  # left alone for a moment instead of making students wait
    with caplog.at_level("INFO"), SessionLocal() as db:
        nearest(db, Scope(me(client), (book,)), embed(["deadlock"])[0], 20)
    assert "outcome=fallback-unavailable" in caplog.text
    assert "deadlock" not in caplog.text and str(book) not in caplog.text


@pytest.mark.parametrize("reply", [{"result": {"points": [{"id": 7}]}}, {"result": None}, {}, []])
def test_a_reply_that_makes_no_sense_is_an_outage(client, standin, monkeypatch, reply):
    book = add(client)
    drain()
    strange = httpx.Client(
        base_url="http://qdrant.test", transport=httpx.MockTransport(lambda _: httpx.Response(200, json=reply))
    )
    monkeypatch.setattr(qdrant, "_client", lambda *_: strange)
    assert look(client, book)[1] == "unavailable"


def test_without_embeddings_keywords_still_work(client, index, monkeypatch):
    book = add(client)
    drain()

    def down(_):
        raise openai.OpenAIError("down")

    monkeypatch.setattr(ai, "_embed", down)
    with SessionLocal() as db:
        found = retrieval.retrieve(db, me(client), [book], "deadlock")
    assert found.passages[0].page_number == 2


def test_shadow_mode_answers_from_postgres(client, index, settings, caplog):
    settings(vector_backend="shadow")
    book = add(client)
    drain()
    with caplog.at_level("INFO"):
        with SessionLocal() as db:
            found = nearest(db, Scope(me(client), (book,)), embed(["deadlock"])[0], 20)
        vectors._shadow.submit(lambda: None).result()
    assert [c for c, _ in found] == list(reversed(chunks(book)))
    assert re.search(r"backend=shadow outcome=compared ms=\S+ expected=2 shared=2 extra=0", caplog.text)


# --- Commands ---


def test_a_backfill_can_stop_and_go_on(client, index, monkeypatch):
    books = [add(client, pages=[[f"Paging number {n} uses frames."]], name=f"{n}.pdf") for n in range(5)]
    with SessionLocal() as db:
        db.execute(
            update(ResourceChunk).where(ResourceChunk.resource_id == books[4]).values(embedding=None)
        )  # was added while no embeddings were set up
        db.commit()
    monkeypatch.setattr(ai, "_embed", lambda _: pytest.fail("a backfill must not pay for embeddings"))
    plan = vector_index.backfill(100, False)
    assert plan == {"documents waiting": 5, "vectors to copy": 4, "passages without a vector of this model": 1}
    assert vector_index.status()["copied"] == 0
    assert vector_index.backfill(2, True)["done now"] == {"copied": 2}
    assert vector_index.status()["copied"] == 2
    vector_index.backfill(100, True)
    assert vector_index.status()["copied"] == 5 and vector_index.status()["waiting"] == 0


def test_a_backfill_does_not_wait_after_an_outage(client, standin):
    book = add(client)
    standin.broken = True
    for _ in range(3):
        drain()
        with SessionLocal() as db:
            db.execute(update(IndexJob).values(next_try_at=func.now()))
            db.commit()
    drain()
    standin.broken = False
    assert vector_index.work() is None  # by itself it would wait
    assert vector_index.backfill(10, True)["done now"] == {"copied": 1}
    assert look(client, book)[1] == "used"


def test_reconciling_finds_and_repairs_differences(client, index):
    book, ghost = add(client), uuid.uuid4()
    drain()
    lost, *_ = chunks(book)
    qdrant._call(
        "POST",
        f"/collections/{qdrant.collection()}/points/delete?wait=true",
        {"filter": {"must": [{"has_id": [str(lost)]}]}},
    )
    qdrant.upsert(uuid.uuid4(), ghost, 1, [(uuid.uuid4(), embed(["paging"])[0])])
    seen = vector_index.reconcile(False)
    assert (seen["vectors missing"], seen["vectors without a passage"]) == (1, 1)
    assert qdrant.count(ghost) == 1
    vector_index.reconcile(True)
    drain()
    after = vector_index.reconcile(False)
    assert (after["vectors missing"], after["vectors without a passage"], qdrant.count(ghost)) == (0, 0, 0)


def test_cleanup_spares_the_collection_in_use(client, index, settings):
    book = add(client)
    drain()
    assert vector_index.cleanup(True)["collections"] == []
    settings(vector_backend="pgvector")
    assert len(vector_index.cleanup(False)["collections"]) == 1 and qdrant.count(book) == 2
    vector_index.cleanup(True)
    assert qdrant.collections() == [] and not job(book).sent
    with pytest.raises(ValueError, match="Not a collection"):
        qdrant.drop("somebody-else")


def test_settings_are_checked():
    base = {"dev_auth_secret": "x" * 40, "embedding_model": "m"}
    assert Settings(**base).vector_backend == "pgvector"
    for wrong in (
        {"vector_backend": "qdrant"},
        {"vector_backend": "qdrant", "qdrant_url": "http://qdrant.example.com:6333"},
        {"qdrant_url": "http://127.0.0.1.example.com:6333"},
        {"qdrant_url": "http://127.0.0.1:6333", "qdrant_prefix": "a-b"},
        {"vector_backend": "shadow", "qdrant_url": "http://127.0.0.1:6333", "embedding_model": ""},
    ):
        with pytest.raises(ValueError, match="MARGINOWL_"):
            Settings(**{**base, **wrong})
    assert Settings(**base, vector_backend="qdrant", qdrant_url="https://qdrant.example.com").qdrant_url


def test_the_trigger_sees_every_change(client):
    book = add(client)
    first = job(book).generation
    with SessionLocal() as db:
        db.execute(update(ResourceChunk).where(ResourceChunk.resource_id == book).values(heading="New"))
        db.commit()
    second = job(book).generation
    with SessionLocal() as db:
        db.execute(text("delete from resource_chunks where resource_id = :r"), {"r": book})
        db.rollback()
    assert second > first and job(book).generation == second
    assert get_settings().vector_backend == "pgvector" and datetime.now(UTC) > job(book).changed_at
    with SessionLocal() as db:
        assert db.get(Resource, book) is not None


def test_the_evaluation_set_scores_the_same_in_both_modes(client, other_client, index, settings, monkeypatch):
    """With made-up vectors, so this compares the two indexes and says nothing about real embeddings."""
    monkeypatch.setattr(ai, "_embed", hashed)
    settings(vector_backend="pgvector", min_vector_similarity=0.2)
    first = evaluate(client, EVALS)
    settings(vector_backend="qdrant")
    real, used = vectors._qdrant, []
    monkeypatch.setattr(vectors, "_qdrant", lambda *a: (drain(), used.append(real(*a)))[1] or used[-1])
    assert evaluate(other_client, EVALS) == first
    assert len(used) > 90


def hashed(texts):
    """Words as directions, so texts that share words are close."""
    out = []
    for t in texts:
        vector = [0.0] * 1536
        for word in re.findall(r"\w{4,}", t.lower()):
            vector[int(hashlib.sha256(word[:6].encode()).hexdigest(), 16) % 1536] += 1.0
        out.append(vector if any(vector) else [1.0] + [0.0] * 1535)
    return out
