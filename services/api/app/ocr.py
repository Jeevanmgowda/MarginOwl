"""Recognises text on scanned pages with Tesseract, and puts it on them as a layer that cannot be seen."""

import io
import logging
import shutil
import subprocess  # noqa: S404, the program and its options are fixed, and the picture goes in as bytes
import threading
import time
import uuid
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium  # type: ignore[import-untyped]
from PIL import ImageStat
from pypdf import PdfReader, PdfWriter, Transformation
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Profile, UsageEvent

log = logging.getLogger(__name__)
READ = "/MarginOwlRecognised"  # in the PDF itself: the pages whose text came from here
FAILED = "/MarginOwlOcrDeferred"  # pages that timed out or failed, tried after fresh pages
LONG_SIDE = 3500
BUDGET = 7 * 60  # seconds. The job itself is stopped after 10 minutes
WINDOWS = Path("C:/Program Files/Tesseract-OCR/tesseract.exe")
EXTRA = {"kn": "kan", "hi": "hin"}
_pdfium = threading.Lock()  # PDFium is not made for threads, and the worker has two


def command() -> str | None:
    chosen = get_settings().tesseract_cmd
    if chosen == "off":
        return None
    return chosen or shutil.which("tesseract") or (str(WINDOWS) if WINDOWS.exists() else None)


@lru_cache
def languages(program: str) -> frozenset[str]:
    try:
        listed = subprocess.run([program, "--list-langs"], capture_output=True, text=True, timeout=20)  # noqa: S603
        return frozenset(listed.stdout.split())
    except (OSError, subprocess.SubprocessError):
        log.exception("Tesseract could not be started")
        return frozenset()


def available() -> bool:
    program = command()
    return program is not None and "eng" in languages(program)


def may_read_page(db: Session, user_id: uuid.UUID) -> bool:
    """Counts one page, unless today's are used up."""
    db.execute(select(Profile.id).where(Profile.id == user_id).with_for_update())
    today = func.date_trunc("day", func.now(), "UTC")
    mine = (UsageEvent.user_id == user_id, UsageEvent.kind == "ocr", UsageEvent.created_at >= today)
    allowed = (db.scalar(select(func.count()).where(*mine)) or 0) < get_settings().daily_ocr_pages
    if allowed:
        db.add(UsageEvent(user_id=user_id, kind="ocr", provider="tesseract", model=""))
    db.commit()
    return allowed


def _meta_pages(data: bytes, key: str) -> list[int]:
    about: Any = PdfReader(io.BytesIO(data)).metadata or {}
    return [int(n) for n in str(about.get(key, "")).split(",") if n.isdigit()]


def recognised(data: bytes) -> set[int]:
    return set(_meta_pages(data, READ))


def add_text(data: bytes, pages: list[int], language: str, may_read: Callable[[], bool]) -> tuple[bytes, set[int]]:
    """Returns the PDF with the text it could read, and the pages that have to wait for another day."""
    program = command()
    assert program is not None  # noqa: S101, checked by available()
    known = languages(program)
    use = "+".join(["eng", *(x for x in [EXTRA.get(language, "")] if x in known)])
    until = time.monotonic() + BUDGET
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        reader.decrypt("")
    writer = PdfWriter(clone_from=reader)
    done = recognised(data)
    old_deferred = [n for n in _meta_pages(data, FAILED) if n not in done]
    deferred_set = set(old_deferred)
    # Try fresh pending pages before previously timed-out/failed pages so failures cannot starve later pages.
    ordered = [n for n in pages if n not in done and n not in deferred_set] + [n for n in old_deferred if n in pages]
    waiting: set[int] = set()
    failed_now: list[int] = []
    stopped = False  # only by the daily limit. A page that takes too long must not hold up the others
    changed = False
    for number in ordered:
        if number in done:
            continue
        if stopped or time.monotonic() > until:
            waiting.add(number)
            continue
        picture = None
        scale = 1.0
        with _pdfium:
            try:
                document = pdfium.PdfDocument(data)
                try:
                    page = document[number - 1]
                    scale = min(300 / 72, LONG_SIDE / max(page.get_size()))
                    picture = page.render(scale=scale).to_pil().convert("L")
                finally:
                    document.close()
            except (pdfium.PdfiumError, IndexError, ValueError, RuntimeError):
                log.warning("PDFium could not render page %s", number)
        if picture is None:
            waiting.add(number)
            failed_now.append(number)
            continue
        if ImageStat.Stat(picture).stddev[0] < 2:
            continue  # nothing is printed on it
        if not may_read():
            stopped = True
            waiting.add(number)
            continue
        packed = io.BytesIO()
        picture.save(packed, "PNG")
        # The layer has the size of the page only when it knows how finely the page was drawn.
        options = ["-l", use, "--dpi", str(round(scale * 72)), "--psm", "3", "-c", "textonly_pdf=1", "pdf"]
        try:
            result = subprocess.run(  # noqa: S603
                [program, "stdin", "stdout", *options], input=packed.getvalue(), capture_output=True, timeout=90
            )
            layer = PdfReader(io.BytesIO(result.stdout)).pages[0] if result.returncode == 0 else None
        except subprocess.TimeoutExpired:
            log.warning("Tesseract timed out on a page")
            waiting.add(number)
            failed_now.append(number)
            continue
        except (OSError, subprocess.SubprocessError):
            layer = None
        if layer is None:
            log.warning("Tesseract could not read a page")
            waiting.add(number)
            failed_now.append(number)
            continue
        target = writer.pages[number - 1]
        if target.rotation:
            target.transfer_rotation_to_content()
        box = target.cropbox  # the part of the page that is shown, and that was drawn above
        fit = Transformation().scale(float(box.width / layer.mediabox.width), float(box.height / layer.mediabox.height))
        target.merge_transformed_page(layer, fit.translate(float(box.left), float(box.bottom)))
        done.add(number)
        changed = True
    failed_set = set(failed_now)
    next_deferred = [n for n in old_deferred if n not in done and n not in failed_set] + failed_now
    if not changed and next_deferred == old_deferred:
        return data, waiting
    writer.add_metadata({READ: ",".join(map(str, sorted(done))), FAILED: ",".join(map(str, next_deferred))})
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue(), waiting
