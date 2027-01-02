"""The job around reading a document. The readers here are small scripts; the browser tests use the real one."""

import sys
import threading
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app import ingest, worker
from app.db import SessionLocal
from app.models import Resource
from tests.conftest import new_subject, upload
from tests.pdfs import make_pdf


@pytest.fixture
def sent(monkeypatch):
    """Uploads stay queued, and the jobs that are sent end up here."""
    ids: list[uuid.UUID] = []
    monkeypatch.setattr(worker, "enqueue", lambda resource_id: ids.append(resource_id) or True)
    return ids


def add(client, count):
    subject = new_subject(client)
    made = [upload(client, subject, make_pdf([[f"Page {i} {uuid.uuid4()}"]]), f"{i}.pdf").json() for i in range(count)]
    return [uuid.UUID(r["id"]) for r in made]


def state(resource_id):
    with SessionLocal() as db:
        return db.execute(select(Resource.status, Resource.status_detail).where(Resource.id == resource_id)).one()


@pytest.mark.parametrize(
    ("script", "limit", "detail"),
    [("import os; os.abort()", 60, "Something went wrong"), ("import time; time.sleep(60)", 1, "too long")],
)
def test_a_reader_that_dies_costs_only_its_document(client, sent, monkeypatch, script, limit, detail):
    monkeypatch.setattr(worker, "READER", [sys.executable, "-c", script])
    monkeypatch.setattr(worker, "READ_LIMIT", limit)
    first, second = add(client, 2)
    sent.clear()
    worker.process_resource(str(first))
    status, message = state(first)
    assert status == "failed" and detail in message
    assert state(second).status == "queued" and sent == [second]


def test_one_student_has_two_documents_read_at_a_time(client, other_client, sent, monkeypatch):
    a, b, c = add(client, 3)
    [theirs] = add(other_client, 1)
    assert ingest.claim(a) and ingest.claim(b)
    assert ingest.claim(a) is None  # a second job for the same document
    sent.clear()
    worker.process_resource(str(c))
    assert state(c).status == "queued" and sent == []
    assert ingest.claim(theirs)
    # A document whose worker disappeared does not take up a place for ever.
    with SessionLocal() as db:
        gone = datetime.now(UTC) - ingest.STUCK_AFTER - timedelta(minutes=1)
        db.execute(update(Resource).where(Resource.id == a).values(status_changed_at=gone))
        db.commit()
    assert ingest.claim(c)
    ingest.read(c)
    assert state(c).status == "ready"


def test_concurrent_claims_respect_the_two_document_limit(client, sent):
    active, first, second = add(client, 3)
    assert ingest.claim(active) is not None
    barrier = threading.Barrier(2)
    results: dict[uuid.UUID, uuid.UUID | None] = {}
    errors: list[BaseException] = []

    def attempt(resource_id: uuid.UUID) -> None:
        try:
            barrier.wait(timeout=10)
            results[resource_id] = ingest.claim(resource_id)
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=attempt, args=(rid,)) for rid in (first, second)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert not any(t.is_alive() for t in threads)
    if errors:
        raise errors[0]
    assert set(results) == {first, second}
    assert sum(owner is not None for owner in results.values()) == 1
    statuses = sorted((state(first).status, state(second).status))
    assert statuses == ["processing", "queued"]


def test_restart_requeues_processing_and_deferred_resources(client, sent):
    first, second, deferred = add(client, 3)
    assert ingest.claim(first) is not None
    assert ingest.claim(second) is not None
    assert ingest.claim(deferred) is None  # deferred when student already has two active
    sent.clear()
    # A sweep before claims expire leaves active readers alone, while still re-sending deferred work.
    worker.requeue_unfinished(stale_only=True)
    assert state(first).status == "processing"
    assert state(second).status == "processing"
    assert state(deferred).status == "queued"
    assert deferred in sent and first not in sent and second not in sent
    sent.clear()
    # Once the active claims expire, stale recovery reclaims them and re-sends all three.
    with SessionLocal() as db:
        gone = datetime.now(UTC) - ingest.STUCK_AFTER - timedelta(minutes=1)
        db.execute(update(Resource).where(Resource.id.in_((first, second))).values(status_changed_at=gone))
        db.commit()
    worker.requeue_unfinished(stale_only=True)
    assert [state(rid).status for rid in (first, second, deferred)] == ["queued", "queued", "queued"]
    assert {first, second, deferred} <= set(sent)


def test_each_document_gets_its_own_reader_and_one_waits(client, sent, monkeypatch):
    """The waiting reader takes the next document, and is never used twice."""
    script = "import sys; line = sys.stdin.readline(); sys.exit(3 if line.strip() else 0)"
    monkeypatch.setattr(worker, "READER", [sys.executable, "-c", script])
    used = []
    monkeypatch.setattr(worker, "_process_start", lambda pid: used.append(pid))
    worker.spare.after_worker_boot(worker.broker, None)
    try:
        documents = add(client, 2)
        for resource in documents:
            waiting = worker.spare.waiting.get()
            worker.spare.waiting.put(waiting)
            worker.process_resource(str(resource))
            assert used[-1] == waiting.pid and waiting.returncode == 3  # it got the id
            assert state(resource).status == "failed"
        last = worker.spare.waiting.get()
        worker.spare.waiting.put(last)
        assert last.poll() is None and last.pid not in used
    finally:
        worker.spare.before_worker_shutdown(worker.broker, None)
    assert last.poll() is not None
