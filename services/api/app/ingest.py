"""PDF text extraction and page-aware chunking. Runs in the background worker."""

import io
import logging
import re
import uuid
from dataclasses import dataclass

from pypdf import PdfReader
from pypdf.errors import PyPdfError
from sqlalchemy import delete, func, update
from sqlalchemy.orm import Session

from app import ai, storage
from app.config import get_settings
from app.db import SessionLocal
from app.models import Resource, ResourceChunk, ResourcePage

log = logging.getLogger(__name__)

CHUNK_CHARS = 2400  # about 600 tokens
OVERLAP_CHARS = 320  # about 80 tokens
MIN_PAGE_CHARS = 10
CHAPTER = re.compile(r"^(chapter|unit|module|part|lecture)\s+([0-9]+|[ivxlc]+)\b.{0,80}$", re.I)
SECTION = re.compile(r"^\d+(\.\d+)+\.?\s+[A-Z].{2,80}$")


class UnreadableDocument(Exception):
    """The message is shown to the student."""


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
            warning = "" if len(text) >= MIN_PAGE_CHARS else "No readable text on this page"
        except (PyPdfError, ValueError, KeyError, TypeError, AttributeError, IndexError, RecursionError):
            text, warning = "", "This page could not be read"
        pages.append((text, warning))
    if all(warning for _, warning in pages):
        raise UnreadableDocument(
            "No readable text was found. This looks like a scanned PDF, and text recognition is not available yet."
        )
    return pages


def chunk_pages(pages: list[str]) -> list[Chunk]:
    """Chunks never cross a page, so every citation points at exactly one page."""
    chunks: list[Chunk] = []
    chapter = heading = ""
    for number, text in enumerate(pages, start=1):
        page_chapter, page_heading = chapter, heading
        for i, line in enumerate(raw.strip() for raw in text.splitlines()):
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


def _set_status(db: Session, resource_id: uuid.UUID, status: str, detail: str = "") -> None:
    db.execute(
        update(Resource)
        .where(Resource.id == resource_id)
        .values(status=status, status_detail=detail, status_changed_at=func.now())
    )
    db.commit()


def process(resource_id: uuid.UUID) -> None:
    """Safe to run twice: it replaces whatever an earlier attempt stored."""
    with SessionLocal() as db:
        resource = db.get(Resource, resource_id)
        if resource is None:
            return  # deleted while it was queued
        _set_status(db, resource_id, "processing")
        try:
            pages = extract_pages(storage.read(resource.storage_key))
            chunks = chunk_pages([text for text, _ in pages])
            vectors, embed_error = ai.embed_chunks([f"{c.heading}\n{c.content}" for c in chunks])
            # The row may have been deleted during extraction; lock it so inserts cannot race a delete.
            if db.get(Resource, resource_id, with_for_update=True, populate_existing=True) is None:
                return
            db.execute(delete(ResourceChunk).where(ResourceChunk.resource_id == resource_id))
            db.execute(delete(ResourcePage).where(ResourcePage.resource_id == resource_id))
            db.add_all(
                ResourcePage(resource_id=resource_id, page_number=n, text=text, warning=warning)
                for n, (text, warning) in enumerate(pages, start=1)
            )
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
            notes = []
            if unread:
                notes.append(f"{unread} of {len(pages)} pages have no readable text and cannot be searched.")
            if embed_error:
                notes.append("Meaning-based search is unavailable for this file, so search uses keywords only.")
            _set_status(db, resource_id, "partial" if unread else "ready", " ".join(notes))
        except UnreadableDocument as e:
            db.rollback()
            _set_status(db, resource_id, "failed", str(e))
        except BaseException:  # includes the worker's time limit, which is not an Exception
            db.rollback()
            _set_status(db, resource_id, "failed", "Something went wrong while reading this file. Try again.")
            raise
