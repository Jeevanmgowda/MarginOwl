import io
import uuid

import pytest
from pypdf import PdfReader, PdfWriter
from sqlalchemy import update

from app import worker
from app.db import SessionLocal
from app.ingest import chunk_pages
from app.models import Resource
from tests.conftest import new_subject, upload
from tests.pdfs import make_pdf


def test_hundred_page_pdf_is_ready(book):
    assert (book["status"], book["page_count"], book["title"]) == ("ready", 100, "OS Textbook.pdf")


def test_scanned_pdf_fails_with_a_reason(client):
    r = upload(client, new_subject(client), make_pdf([[], []]))
    resource = client.get(f"resources/{r.json()['id']}").json()
    assert resource["status"] == "failed"
    assert "not set up" in resource["status_detail"]


def test_pdf_with_some_blank_pages_is_partial(client):
    r = upload(client, new_subject(client), make_pdf([["Paging divides memory into frames."], []]))
    resource = client.get(f"resources/{r.json()['id']}").json()
    assert resource["status"] == "partial"
    assert "1 of 2 pages" in resource["status_detail"]


def test_damaged_and_encrypted_pdfs_fail(client):
    subject = new_subject(client)
    writer = PdfWriter(PdfReader(io.BytesIO(make_pdf([["Secret paging notes."]]))))
    writer.encrypt("password")
    locked = io.BytesIO()
    writer.write(locked)
    for data, reason in [(b"%PDF-1.7 broken", "damaged"), (locked.getvalue(), "password")]:
        r = upload(client, subject, data)
        resource = client.get(f"resources/{r.json()['id']}").json()
        assert resource["status"] == "failed"
        assert reason in resource["status_detail"]


def test_upload_checks(client, settings):
    subject = new_subject(client)
    assert upload(client, subject, b"MZ not a pdf", "fake.pdf").status_code == 415
    pdf = make_pdf([["Paging divides memory into frames."]])
    assert upload(client, subject, pdf).status_code == 201
    assert upload(client, subject, pdf).status_code == 409
    settings(max_storage_bytes=len(pdf) + 10)
    assert upload(client, subject, make_pdf([["Another file."]])).status_code == 413
    settings(max_upload_bytes=100)
    assert upload(client, subject, pdf).status_code == 413


def test_queue_outage_is_reported_and_can_be_retried(client, monkeypatch):
    working = worker.enqueue
    monkeypatch.setattr(worker, "enqueue", lambda _: False)
    resource = upload(client, new_subject(client), make_pdf([["Paging divides memory."]])).json()
    assert resource["status"] == "failed"
    monkeypatch.setattr(worker, "enqueue", working)
    client.post(f"resources/{resource['id']}/retry")
    assert client.get(f"resources/{resource['id']}").json()["status"] == "ready"
    assert client.post(f"resources/{resource['id']}/retry").status_code == 409


def test_position_is_saved_and_clamped(client, book):
    client.put(f"resources/{book['id']}/position", json={"page": 42})
    assert client.get(f"resources/{book['id']}").json()["last_page"] == 42
    client.put(f"resources/{book['id']}/position", json={"page": 5000})
    assert client.get(f"resources/{book['id']}").json()["last_page"] == 100


@pytest.mark.parametrize("length", [100, 2400, 2401, 9000])
def test_chunks_cover_the_whole_page(length):
    text = " ".join(f"Sentence number {n} is here." for n in range(500))[:length]
    chunks = chunk_pages([text])
    assert all(len(c.content) <= 2400 for c in chunks)
    position = 0
    for c in chunks:
        start = text.index(c.content, max(0, position - 400))
        assert start <= position + 1
        position = start + len(c.content)
    assert position >= len(text.rstrip())


def test_headings_follow_the_text():
    chunks = chunk_pages(["Contents\nChapter 2 Paging ..... 9", "Chapter 1 Basics\nIntro text.", "More intro text."])
    assert [c.chapter for c in chunks] == ["", "Chapter 1 Basics", "Chapter 1 Basics"]


def test_a_document_goes_on_after_a_crash(client):
    resource = upload(client, new_subject(client), make_pdf([["Paging divides memory."]])).json()["id"]
    with SessionLocal() as db:
        db.execute(update(Resource).where(Resource.id == uuid.UUID(resource)).values(status="processing"))
        db.commit()
    worker.requeue_unfinished()
    assert client.get(f"resources/{resource}").json()["status"] == "ready"
