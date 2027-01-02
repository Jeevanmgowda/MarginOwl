import io
import shutil
import threading
import uuid
from datetime import timedelta

import docx
import pptx
import pypdfium2 as pdfium
import pytest
from docx.oxml import parse_xml
from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
from sqlalchemy import select, update

from app import convert, ingest, ocr, orphans, storage
from app.config import get_settings
from app.db import SessionLocal
from app.models import Resource, UsageEvent
from tests.conftest import new_subject, upload
from tests.pdfs import make_pdf

TESSERACT = shutil.which("tesseract") or (str(ocr.WINDOWS) if ocr.WINDOWS.exists() else None)
needs_ocr = pytest.mark.skipif(TESSERACT is None, reason="Tesseract is not installed")
KANNADA, HINDI = "ಕಾರ್ಯಾಚರಣಾ ವ್ಯವಸ್ಥೆ", "ऑपरेटिंग सिस्टम"
MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math"


@pytest.fixture
def recognition(settings):
    settings(tesseract_cmd=TESSERACT)


def picture(text="", size=(1000, 1400), kind="JPEG", exif=None, comment=None):
    image = Image.new("RGB", size, "white")
    font = ImageFont.truetype(str(convert.FONTS / "DejaVuSans.ttf"), 34)
    ImageDraw.Draw(image).multiline_text((60, 80), text, "black", font, spacing=14)
    out = io.BytesIO()
    options = {**({"exif": exif} if exif else {}), **({"comment": comment} if comment else {})}
    image.save(out, kind, **options)
    return out.getvalue()


def scan(texts, rotate=0):
    """Pages that are only pictures. An empty text gives a blank page."""
    out = io.BytesIO()
    images = [Image.open(io.BytesIO(picture(t))) for t in texts]
    images[0].save(out, "PDF", save_all=True, append_images=images[1:], resolution=120)
    if rotate:
        writer = PdfWriter(clone_from=io.BytesIO(out.getvalue()))
        for page in writer.pages:
            page.rotate(rotate)
        out = io.BytesIO()
        writer.write(out)
    return out.getvalue()


def send(client, data, name, subject=None):
    r = upload(client, subject or new_subject(client), data, name)
    assert r.status_code == 201, r.text
    return client.get(f"resources/{r.json()['id']}").json()


def pages_of(client, resource):
    r = client.get(f"resources/{resource['id']}/file")
    assert r.headers["content-type"] == "application/pdf"
    return [p.extract_text() for p in PdfReader(io.BytesIO(r.content)).pages]


def word_file():
    d = docx.Document()
    d.add_heading("Operating Systems", 0)
    d.add_heading("Deadlocks and how a very long heading that needs more than one line on the page still works", 1)
    d.add_paragraph("A deadlock leaves processes blocked. α ≤ β <img src='file:///secret'/>")
    d.add_paragraph("Mutual exclusion", style="List Bullet")
    table = d.add_table(1, 2)
    table.cell(0, 0).text, table.cell(0, 1).text = "Banker", "Avoidance"
    d.add_paragraph(KANNADA)
    d.add_paragraph(HINDI)
    p = d.add_paragraph("Formula: ")
    p._p.append(parse_xml(f'<m:oMath xmlns:m="{MATH}"><m:r><m:t>E=mc²</m:t></m:r></m:oMath>'))
    d.add_heading("Recovery", 2)
    d.add_picture(io.BytesIO(picture("Diagram", (300, 200), "PNG")))
    out = io.BytesIO()
    d.save(out)
    return out.getvalue()


def test_a_word_file_keeps_its_words_and_headings(client):
    resource = send(client, word_file(), "notes.docx")
    assert (resource["status"], resource["title"], resource["status_detail"]) == ("ready", "notes.docx", "")
    text = "\n".join(pages_of(client, resource))
    flat = " ".join(text.split())
    for part in ("A deadlock leaves", "α ≤ β <img src='file:///secret'/>", "• Mutual", "Banker | Avoidance", "E=mc²"):
        assert part in flat, part
    # Letters that join need their own fonts. The order of a few signs may differ.
    assert KANNADA[:4] in flat and HINDI[:4] in flat
    with SessionLocal() as db:
        row = db.get(Resource, uuid.UUID(resource["id"]))
        data = storage.read(row.storage_key)
        assert row.storage_key.endswith(".pdf") and row.size_bytes == len(data)
    headings, _ = ingest.own_headings(data)
    chunks = ingest.chunk_pages([t for t, _ in ingest.extract_pages(data)], headings)
    assert chunks[0].chapter.startswith("Deadlocks and how a very long") and chunks[0].chapter.endswith("still works")


def deck(text="First point"):
    p = pptx.Presentation()
    for n in range(3):
        slide = p.slides.add_slide(p.slide_layouts[1])
        slide.shapes.title.text = f"Slide title {n + 1}"
        slide.placeholders[1].text = "\n".join([text] * (80 if n == 1 else 1))
        slide.notes_slide.notes_text_frame.text = f"Say this {n + 1}"
    group = p.slides[2].shapes.add_group_shape()
    group.shapes.add_textbox(0, 0, 100, 100).text_frame.text = "Inside a group"
    out = io.BytesIO()
    p.save(out)
    return out.getvalue()


def test_every_slide_is_one_page(client):
    resource = send(client, deck(), "deck.pptx")
    assert (resource["status"], resource["page_count"]) == ("ready", 3)
    pages = pages_of(client, resource)
    for n, page in enumerate(pages, start=1):
        assert f"Slide title {n}" in page and f"Notes: Say this {n}" in page
    assert pages[1].count("First point") == 80 and "Inside a group" in pages[2]


def test_files_that_cannot_be_used_say_why(client, settings):
    subject = new_subject(client)
    old = upload(client, subject, b"\xd0\xcf\x11\xe0" + b"x" * 100, "old.doc")
    assert old.status_code == 415 and ".docx" in old.json()["detail"]
    assert upload(client, subject, b"PK\x03\x04 broken", "x.docx").status_code == 415
    photo = upload(client, subject, picture("Text"), "photo.jpg")
    assert photo.status_code == 409 and "not set up" in photo.json()["detail"]
    broken = word_file().replace(b"word/styles.xml", b"word/stylez.xml")
    assert send(client, broken, "broken.docx", subject)["status"] in ("failed", "ready")


def test_a_file_that_unpacks_too_large_is_refused(client, monkeypatch):
    monkeypatch.setattr(convert, "MAX_UNPACKED", 1000)
    resource = send(client, word_file(), "bomb.docx")
    assert resource["status"] == "failed" and "too large" in resource["status_detail"]
    assert client.get(f"resources/{resource['id']}/file").status_code == 409


def test_only_photos_are_put_together(client, recognition):
    files = [("file", ("a.jpg", picture("A"), "image/jpeg")), ("file", ("b.pdf", make_pdf([["Text here."]]), "x"))]
    r = client.post("resources", data={"subject_id": new_subject(client)}, files=files)
    assert r.status_code == 415


def test_photos_lose_their_place_and_are_turned():
    exif = Image.Exif()
    exif[0x0112] = 6  # held sideways
    exif[0x010F] = "SecretPhone"
    data = convert.photos_to_pdf(
        [picture("Hi", (1400, 1000), exif=exif, comment=b"SecretComment"), picture("Hi", kind="PNG")]
    )
    assert b"SecretPhone" not in data and b"SecretComment" not in data
    first, second = PdfReader(io.BytesIO(data)).pages
    assert first.mediabox.height > first.mediabox.width and second.mediabox.height > second.mediabox.width


@needs_ocr
def test_photos_become_one_document_in_order(client, recognition):
    words = ["Paging divides memory", "Round robin scheduling", "Banker algorithm"]
    files = [("file", ("Unit 3.jpg", picture(w), "image/jpeg")) for w in words]
    r = client.post("resources", data={"subject_id": new_subject(client)}, files=files)
    resource = client.get(f"resources/{r.json()['id']}").json()
    assert (resource["status"], resource["page_count"]) == ("ready", 3), resource
    assert "can contain mistakes" in resource["status_detail"]
    assert all(w in page for w, page in zip(words, pages_of(client, resource), strict=True))
    hits = client.get(f"resources/{resource['id']}/search", params={"q": "round robin"}).json()["hits"]
    assert [h["page_number"] for h in hits] == [2]


@needs_ocr
@pytest.mark.parametrize("turned", [0, 90, 180, 270])
def test_the_recognised_words_lie_on_the_printed_ones(turned, settings, recognition):
    # Stored turned by hand and shown upright, as scanners do.
    plain = scan(["Deadlock"])
    if turned:
        image = Image.open(io.BytesIO(picture("Deadlock"))).rotate(turned, expand=True)
        out = io.BytesIO()
        image.save(out, "PDF", resolution=120)
        writer = PdfWriter(clone_from=io.BytesIO(out.getvalue()))
        writer.pages[0].rotate(turned)
        out = io.BytesIO()
        writer.write(out)
        plain = out.getvalue()
    data, waiting = ocr.add_text(plain, [1], "en", lambda: True)
    assert not waiting and ocr.recognised(data) == {1}
    page = pdfium.PdfDocument(data)[0]
    text = page.get_textpage()
    start = text.get_text_range().index("Deadlock")
    left, bottom, right, top = text.get_charbox(start)
    width, height = page.get_size()
    # The word was drawn at 60 and 80 of 1000 and 1400 points.
    assert abs(left / width - 0.06) < 0.02 and abs((height - top) / height - 0.065) < 0.02, (left, top, width, height)


@needs_ocr
def test_a_long_scan_goes_on_another_day(client, recognition, settings):
    settings(daily_ocr_pages=2)
    texts = ["Page one words", "", "Page three words", "Page four words"]
    resource = send(client, scan(texts), "scan.pdf")
    assert (resource["status"], resource["waiting_pages"]) == ("partial", 1), resource
    usage = client.get("usage").json()
    assert (usage["ai_responses_today"], usage["ai_cards_today"]) == (0, 0)
    # Advance past the UTC daily reset boundary while keeping daily_ocr_pages=2 fixed.
    with SessionLocal() as db:
        db.execute(
            update(UsageEvent)
            .where(UsageEvent.kind == "ocr")
            .values(created_at=UsageEvent.created_at - timedelta(days=1))
        )
        db.commit()
    assert client.post(f"resources/{resource['id']}/retry").status_code == 200
    after = client.get(f"resources/{resource['id']}").json()
    assert (after["status"], after["waiting_pages"]) == ("partial", 0)
    assert "3 pages was recognised" in after["status_detail"] and "1 of 4 pages" in after["status_detail"]
    pages = pages_of(client, after)
    assert "one" in pages[0] and "four" in pages[3]
    assert client.post(f"resources/{resource['id']}/retry").status_code == 409  # the blank page is no reason
    assert len(list((get_settings().storage_dir / files_of(client)).iterdir())) == 1


def files_of(client):
    return client.get("me").json()["id"]


@needs_ocr
def test_a_page_that_takes_too_long_does_not_hold_up_the_others(recognition, monkeypatch):
    run, calls = ocr.subprocess.run, []

    def first_hangs(command, **options):
        if "pdf" in command:
            calls.append(command)
            if len(calls) == 1:
                raise ocr.subprocess.TimeoutExpired(command, 90)
        return run(command, **options)

    monkeypatch.setattr(ocr.subprocess, "run", first_hangs)
    data, waiting = ocr.add_text(scan(["Page one words", "Page two words"]), [1, 2], "en", lambda: True)
    assert waiting == {1} and ocr.recognised(data) == {2}


@needs_ocr
def test_deleting_during_recognition_leaves_no_file(client, recognition, monkeypatch):
    subject, add_text = new_subject(client), ocr.add_text

    def slow(*args):
        done = add_text(*args)
        with SessionLocal() as db:
            db.delete(db.scalars(select(Resource).where(Resource.subject_id == uuid.UUID(subject))).one())
            db.commit()
        return done

    monkeypatch.setattr(ocr, "add_text", slow)
    upload(client, subject, scan(["Some words here"]), "scan.pdf")
    # Removing the original was the job of whoever deleted the row, which is this test.
    [left] = (get_settings().storage_dir / files_of(client)).iterdir()
    assert ocr.recognised(left.read_bytes()) == set()


@needs_ocr
def test_a_later_failure_keeps_what_was_read(client, recognition, settings, monkeypatch):
    settings(daily_ocr_pages=1)
    resource = send(client, scan(["Page one words", "Page two words"]), "scan.pdf")

    def broken(*_):
        raise RuntimeError

    monkeypatch.setattr(ocr, "add_text", broken)
    with pytest.raises(RuntimeError):
        client.post(f"resources/{resource['id']}/retry")
    assert client.get(f"resources/{resource['id']}").json()["status"] == "partial"
    assert "one" in pages_of(client, resource)[0]


def test_replacement_pdf_survives_orphan_cleanup_before_commit(client, monkeypatch):
    subject = new_subject(client)
    data = word_file()
    saved, resume = threading.Event(), threading.Event()
    new_keys: list[str] = []
    real_save = storage.save

    def pause_on_replacement(key, content):
        real_save(key, content)
        if key.endswith(".pdf"):
            new_keys.append(key)
            saved.set()
            assert resume.wait(timeout=10)

    monkeypatch.setattr(storage, "save", pause_on_replacement)
    worker_error: list[BaseException] = []

    def run_upload():
        try:
            r = upload(client, subject, data, "notes.docx")
            assert r.status_code == 201, r.text
        except BaseException as exc:
            worker_error.append(exc)

    thread = threading.Thread(target=run_upload)
    thread.start()
    try:
        assert saved.wait(timeout=10)
        assert len(new_keys) == 1
        with SessionLocal() as db:
            lost = orphans.find(db)
        for key in lost:
            storage.delete(key)
        assert new_keys[0] not in lost
    finally:
        resume.set()
        thread.join(timeout=10)
    assert not thread.is_alive()
    assert not worker_error
    [resource] = client.get("resources", params={"subject_id": subject}).json()
    assert resource["status"] == "ready"
    assert "deadlock" in " ".join(pages_of(client, resource)).lower()
