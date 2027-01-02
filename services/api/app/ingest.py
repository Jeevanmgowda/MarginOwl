"""Text extraction and page-aware chunking. Runs in the background worker."""

import gc
import io
import logging
import os
import re
import signal
import subprocess  # noqa: S404, used only to terminate this reader's own process tree on timeout
import sys
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from pypdf import PdfReader
from pypdf.errors import PyPdfError
from sqlalchemy import case, delete, func, select, update
from sqlalchemy.orm import Session

from app import ai, convert, ocr, storage
from app.config import get_settings
from app.convert import UnreadableDocument
from app.db import SessionLocal
from app.models import Profile, Resource, ResourceChunk, ResourcePage

log = logging.getLogger(__name__)

CHUNK_CHARS = 2400  # about 600 tokens
OVERLAP_CHARS = 320  # about 80 tokens
MIN_PAGE_CHARS = 10
CHAPTER = re.compile(r"^(chapter|unit|module|part|lecture)\s+([0-9]+|[ivxlc]+)\b.{0,80}$", re.I)
SECTION = re.compile(r"^\d+(\.\d+)+\.?\s+[A-Z].{2,80}$")


STUCK_AFTER = timedelta(minutes=15)  # longer than the worker lets one document take
WAITING = "Waiting for text recognition"
UNPRINTED = "No readable text on this page"


@dataclass
class Chunk:
    page_number: int
    chapter: str
    heading: str
    content: str


def extract_pages(data: bytes) -> list[tuple[str, str]]:
    """Return (text, warning) for each page."""
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise UnreadableDocument("This PDF is password protected. Remove the password and upload it again.")
        count = len(reader.pages)
    except UnreadableDocument:
        raise
    except Exception as e:  # pypdf raises many types on damaged files
        log.warning("PDF could not be opened: %s", type(e).__name__)
        raise UnreadableDocument("This PDF is damaged and could not be opened.") from e
    limit = get_settings().max_pages
    if count > limit:
        raise UnreadableDocument(f"This PDF has {count} pages. The limit is {limit}.")

    pages: list[tuple[str, str]] = []
    for number in range(count):
        try:
            text = (reader.pages[number].extract_text() or "").replace("\x00", "")
            # Lone surrogates cannot be stored as UTF-8.
            text = text.encode("utf-8", "ignore").decode("utf-8").strip()
            warning = "" if len(text) >= MIN_PAGE_CHARS else UNPRINTED
        except (PyPdfError, ValueError, KeyError, TypeError, AttributeError, IndexError, RecursionError):
            text, warning = "", "This page could not be read"
        pages.append((text, warning))
    return pages


def own_headings(data: bytes) -> tuple[dict[int, list[tuple[int, str]]], str]:
    """The headings of a converted Word file or presentation by page, and what got lost on the way.

    The outline of other PDFs is not used, because it often does not match the text on the page.
    """
    reader = PdfReader(io.BytesIO(data))
    about = reader.metadata
    if about is None or not (about.creator or "").startswith(convert.CREATOR):
        return {}, ""
    found: dict[int, list[tuple[int, str]]] = {}
    # A slide title is no chapter, or the study plan would have one topic for each slide.
    first = 1 if "pptx" in (about.creator or "") else 0

    def walk(items: list[Any], level: int) -> None:
        for item in items:
            if isinstance(item, list):
                walk(item, level + 1)
            else:
                page = (reader.get_destination_page_number(item) or 0) + 1
                found.setdefault(page, []).append((level, str(item.title)))

    walk(reader.outline, first)
    return found, about.subject or ""


def chunk_pages(pages: list[str], headings: dict[int, list[tuple[int, str]]] | None = None) -> list[Chunk]:
    """Chunks never cross a page, so every citation points at exactly one page."""
    chunks: list[Chunk] = []
    chapter = heading = ""
    for number, text in enumerate(pages, start=1):
        page_chapter, page_heading = chapter, heading
        known = list((headings or {}).get(number, []))
        for i, line in enumerate(raw.strip() for raw in text.splitlines()):
            # A long heading goes on in the next line.
            if known and line and known[0][1].startswith(" ".join(line.split())):
                level, name = known.pop(0)
                heading = name
                if level == 0:
                    chapter = name
                if i < 5:
                    page_chapter, page_heading = chapter, heading
                continue
            # A trailing page number means a table-of-contents entry, not a heading.
            if re.search(r"(\.{3,}|\s{2,})\s*\d+$", line):
                continue
            if CHAPTER.match(line):
                chapter = heading = line
            elif SECTION.match(line):
                heading = line
            else:
                continue
            if i < 5:  # the heading opens this page, so it describes the page's text
                page_chapter, page_heading = chapter, heading
        start = 0
        while start < len(text):
            end = min(start + CHUNK_CHARS, len(text))
            if end < len(text):
                # Prefer to break at a sentence or line end in the second half of the chunk.
                half = start + CHUNK_CHARS // 2
                cut = max(text.rfind(". ", half, end), text.rfind("\n", half, end))
                end = cut + 1 if cut > 0 else end
            content = text[start:end].strip()
            if len(content) >= MIN_PAGE_CHARS:
                chunks.append(Chunk(number, page_chapter, page_heading, content))
            if end == len(text):
                break
            start = end - OVERLAP_CHARS
    return chunks


def _set_status(
    db: Session, resource_id: uuid.UUID, status: str, detail: str = "", expected_key: str | None = None
) -> None:
    query = update(Resource).where(Resource.id == resource_id)
    if expected_key is not None:
        query = query.where(Resource.storage_key == expected_key)
    db.execute(query.values(status=status, status_detail=detail, status_changed_at=func.now()))
    db.commit()


def mark_interrupted(resource_id: uuid.UUID, detail: str, claimed_at: datetime | None = None) -> None:
    """Marks a still-processing resource failed or partial with a fresh session after memory is freed."""
    query = update(Resource).where(Resource.id == resource_id, Resource.status == "processing")
    if claimed_at is not None:
        query = query.where(Resource.status_changed_at == claimed_at)
    with SessionLocal() as db:
        db.execute(
            query.values(
                status=case((Resource.page_count.is_not(None), "partial"), else_="failed"),
                status_detail=detail,
                status_changed_at=func.now(),
            )
        )
        db.commit()


def plural(pages: int) -> str:
    return "1 page" if pages == 1 else f"{pages} pages"


def _nothing_to_read(pages: list[tuple[str, str]]) -> str:
    if any(warning == WAITING for _, warning in pages):
        return (
            "Text recognition did not finish for these pages yet. "
            "Try again later, or tomorrow if today's allowance is used up."
        )
    if ocr.available():
        return "No readable text was found. A sharper scan or photo in good light may help."
    return "No readable text was found. This looks scanned, and text recognition is not set up on this server."


def _delete_file(key: str) -> None:
    try:
        storage.delete(key)
    except Exception:  # the student's document is fine without it
        log.exception("Orphaned file left in storage: %s", key)


def _abandon(db: Session, resource_id: uuid.UUID, new_key: str) -> None:
    """Removes a file that was written but never put to use."""
    if new_key and db.scalar(select(Resource.storage_key).where(Resource.id == resource_id)) != new_key:
        _delete_file(new_key)


def _staged_path(resource_id: uuid.UUID, attempt: str = "") -> Path:
    name = f"{resource_id}.{attempt}" if attempt else str(resource_id)
    return get_settings().storage_dir.parent / "staged" / name


def _record_staged(resource_id: uuid.UUID, key: str, attempt: str = "") -> None:
    path = _staged_path(resource_id, attempt)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(key, encoding="utf-8")
    except OSError:
        log.warning("Could not record staged file %s for %s", key, resource_id)


def cleanup_staged(resource_id: uuid.UUID, attempt: str = "") -> None:
    """Removes a staged replacement file if the database never committed it (e.g. after SIGKILL)."""
    path = _staged_path(resource_id, attempt)
    try:
        key = path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return
    except OSError:
        log.warning("Could not read staged record for %s", resource_id)
        return
    try:
        if key:
            with SessionLocal() as db:
                if db.scalar(select(Resource.storage_key).where(Resource.id == resource_id)) != key:
                    _delete_file(key)
    finally:
        path.unlink(missing_ok=True)


def claim(resource_id: uuid.UUID) -> tuple[uuid.UUID, datetime] | None:
    """Takes a queued document and returns its owner and claim timestamp, unless enough of theirs are being read."""
    with SessionLocal() as db:
        owner_id = db.scalar(select(Resource.user_id).where(Resource.id == resource_id))
        # Two jobs of one student must not count at the same time.
        db.execute(select(Profile.id).where(Profile.id == owner_id).with_for_update())
        busy = select(func.count()).where(
            Resource.user_id == owner_id,
            Resource.status == "processing",
            Resource.status_changed_at > func.now() - STUCK_AFTER,  # the worker that read older ones is gone
        )
        if (db.scalar(busy) or 0) >= get_settings().concurrent_documents:
            return None
        row = db.execute(
            update(Resource)
            .where(Resource.id == resource_id, Resource.status == "queued")
            .values(status="processing", status_detail="", status_changed_at=func.now())
            .returning(Resource.user_id, Resource.status_changed_at)
        ).one_or_none()
        db.commit()
        return (row[0], row[1]) if row is not None else None


def process(resource_id: uuid.UUID) -> None:
    if claim(resource_id):
        read(resource_id)


def read(resource_id: uuid.UUID, attempt: str = "") -> None:
    """Reads a claimed document. Safe to run twice: it replaces whatever an earlier attempt stored."""
    with SessionLocal() as db:
        resource = db.get(Resource, resource_id)
        if resource is None:
            return  # deleted in the meantime
        old_key, new_key = resource.storage_key, ""
        owner_id = resource.user_id
        read_before = resource.page_count is not None
        db.commit()  # reading can take minutes, and must not hold a transaction open
        try:
            data = original = storage.read(old_key)
            if not old_key.endswith(".pdf"):
                data = convert.office_to_pdf(data, "docx" if old_key.endswith(".docx") else "pptx")
            pages = extract_pages(data)
            headings, lost = own_headings(data)
            if (scanned := [n for n, (_, warning) in enumerate(pages, start=1) if warning]) and ocr.available():
                user_id, language = resource.user_id, db.get_one(Profile, resource.user_id).language
                db.commit()  # this takes minutes, and must not hold a transaction open
                data, waiting = ocr.add_text(data, scanned, language, lambda: ocr.may_read_page(db, user_id))
                pages = [
                    (text, WAITING if n in waiting else warning)
                    for n, (text, warning) in enumerate(extract_pages(data), start=1)
                ]
            unreadable = all(warning for _, warning in pages)
            chunks = [] if unreadable else chunk_pages([text for text, _ in pages], headings)
            vectors, embed_error = (
                (None, None) if unreadable else ai.embed_chunks([f"{c.heading}\n{c.content}" for c in chunks])
            )
            # The row may have been deleted during extraction; lock it so inserts cannot race a delete.
            if data is not original:
                # A new name, because a store may refuse to replace a file.
                new_key = f"{old_key.rsplit('/', 1)[0]}/{uuid.uuid4()}.pdf"
                _record_staged(resource_id, new_key, attempt)
                storage.save(new_key, data)
            # Lock Profile before Resource to match account deletion and upload storage checks.
            db.execute(select(Profile.id).where(Profile.id == owner_id).with_for_update())
            locked = db.get(Resource, resource_id, with_for_update=True, populate_existing=True)
            if locked is None or locked.storage_key != old_key:
                if new_key:
                    _delete_file(new_key)
                return
            if unreadable and read_before:
                db.rollback()
                _abandon(db, resource_id, new_key)
                new_key = ""
                _set_status(db, resource_id, "failed", _nothing_to_read(pages), expected_key=old_key)
                return
            if new_key:
                if storage.used(db, owner_id) - locked.size_bytes + len(data) > get_settings().max_storage_bytes:
                    message = "Updating this file would go over your storage limit. Delete a file first and try again."
                    db.rollback()
                    _abandon(db, resource_id, new_key)
                    new_key = ""
                    _set_status(db, resource_id, "partial" if read_before else "failed", message, expected_key=old_key)
                    return
                locked.storage_key, locked.size_bytes = new_key, len(data)
            db.execute(delete(ResourceChunk).where(ResourceChunk.resource_id == resource_id))
            db.execute(delete(ResourcePage).where(ResourcePage.resource_id == resource_id))
            db.add_all(
                ResourcePage(resource_id=resource_id, page_number=n, text=text, warning=warning)
                for n, (text, warning) in enumerate(pages, start=1)
            )
            if unreadable:
                _set_status(db, resource_id, "failed", _nothing_to_read(pages))
                if new_key:
                    _delete_file(old_key)
                return
            db.add_all(
                ResourceChunk(
                    user_id=resource.user_id,
                    resource_id=resource_id,
                    position=i,
                    page_number=c.page_number,
                    chapter=c.chapter,
                    heading=c.heading,
                    content=c.content,
                    embedding=vectors[i] if vectors else None,
                    embedding_model=get_settings().embedding_model if vectors else None,
                )
                for i, c in enumerate(chunks)
            )
            resource.page_count = len(pages)
            unread = sum(1 for _, warning in pages if warning)
            later = sum(1 for _, warning in pages if warning == WAITING)
            notes = [lost] if lost else []
            if later:
                notes.append(
                    f"{later} of {len(pages)} pages still have to be recognised. "
                    f"Up to {get_settings().daily_ocr_pages} are read a day."
                )
            if unread > later:
                notes.append(f"{unread - later} of {len(pages)} pages have no readable text and cannot be searched.")
            if recognised := len(ocr.recognised(data)):
                notes.append(f"The text of {plural(recognised)} was recognised from pictures and can contain mistakes.")
            if embed_error:
                notes.append("Meaning-based search is unavailable for this file, so search uses keywords only.")
            _set_status(db, resource_id, "partial" if unread else "ready", " ".join(notes))
            if new_key:
                _delete_file(old_key)
        except UnreadableDocument as e:
            db.rollback()
            _abandon(db, resource_id, new_key)
            _set_status(db, resource_id, "failed", str(e), expected_key=old_key)
        except MemoryError:
            data = original = b""
            pages = []
            chunks = []
            vectors = None
            gc.collect()
            db.rollback()
            _abandon(db, resource_id, new_key)
            status = "partial" if read_before else "failed"
            _set_status(
                db,
                resource_id,
                status,
                "This file needed too much memory to read. Try a smaller file.",
                expected_key=old_key,
            )
            raise
        except BaseException:  # includes the worker's time limit, which is not an Exception
            db.rollback()
            _abandon(db, resource_id, new_key)
            # What was read on an earlier day is still there.
            status = "partial" if read_before else "failed"
            _set_status(
                db,
                resource_id,
                status,
                "Something went wrong while reading this file. Try again.",
                expected_key=old_key,
            )
            raise


READ_LIMIT = 10 * 60  # seconds


def _kill_self_tree() -> None:
    if sys.platform == "win32":
        subprocess.run(  # noqa: S603
            ["taskkill", "/T", "/F", "/PID", str(os.getpid())],  # noqa: S607
            capture_output=True,
            check=False,
        )
    else:
        os.killpg(0, signal.SIGKILL)  # type: ignore[attr-defined]


if __name__ == "__main__":  # the worker starts this, see app/worker.py
    # It waits here with everything loaded. Without a line, the worker is gone.
    if not (line := sys.stdin.readline().strip()):
        sys.exit()
    parts = line.split()
    rid = uuid.UUID(parts[0])
    attempt = parts[1] if len(parts) > 1 else ""
    limit = float(sys.argv[1]) if len(sys.argv) > 1 else READ_LIMIT
    # Bounds this reader's lifetime even if the worker itself is killed with SIGKILL.
    watchdog = threading.Timer(limit, _kill_self_tree)
    watchdog.daemon = True
    watchdog.start()
    try:
        read(rid, attempt)
    finally:
        watchdog.cancel()
