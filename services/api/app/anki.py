"""Reads the notes of an Anki package. Only text is taken, and every card starts as new."""

import io
import json
import re
import sqlite3
import sys
import time
import zipfile
from collections import defaultdict
from html.parser import HTMLParser

from fastapi import HTTPException

if sys.version_info >= (3, 14):
    from compression import zstd
else:
    from backports import zstd

MAX_UNPACKED = 200 * 1024 * 1024
MAX_ROWS = 5000
MAX_CLOZE_FIELD = 20_000
SECONDS = 20
# Newest first. A new package also has an old collection, with one card that says "please update".
COLLECTIONS = ("collection.anki21b", "collection.anki21", "collection.anki2")
BLANK = re.compile(r"\{\{c(\d+)::((?:(?!\{\{|\}\}|::).)*)(?:::((?:(?!\{\{|\}\}).)*))?\}\}", re.S)
MATHS = (
    (re.compile(r"\\\((.+?)\\\)", re.S), r"$\1$"),
    (re.compile(r"\\\[(.+?)\\\]", re.S), r"$$\1$$"),
    (re.compile(r"\[\$\$\](.+?)\[/\$\$\]", re.S), r"$$\1$$"),
    (re.compile(r"\[\$\](.+?)\[/\$\]", re.S), r"$\1$"),
    (re.compile(r"\[latex\](.+?)\[/latex\]", re.S), r"\1"),
)
SOUND = re.compile(r"\[sound:[^\]]*\]")


class _Text(HTMLParser):
    """Words and line breaks. Nothing else of the HTML is kept."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden = 0
        self.media = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "style"):
            self.hidden += 1
        elif tag in ("br", "div", "p", "li", "tr", "h1", "h2", "h3"):
            self.parts.append("\n- " if tag == "li" else "\n")
        self.media |= tag in ("img", "audio", "video")

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style") and self.hidden:
            self.hidden -= 1
        elif tag in ("div", "p", "li", "tr", "h1", "h2", "h3"):
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(data)


def to_text(html: str) -> tuple[str, bool]:
    """The text of a field, and whether it had a picture or sound."""
    parser = _Text()
    parser.feed(html)
    parser.close()
    text = "".join(parser.parts).replace("\xa0", " ").replace("\x00", "")
    heard = bool(SOUND.search(text))
    text = SOUND.sub("", text)
    for pattern, by in MATHS:
        text = pattern.sub(by, text)
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip(), parser.media or heard


def _collection(data: bytes) -> bytes:
    broken = HTTPException(415, "That is not an Anki package. In Anki, choose Export and then the .apkg format.")
    too_large = HTTPException(413, "That Anki collection is too large. Export one deck at a time.")
    try:
        package = zipfile.ZipFile(io.BytesIO(data))
        name = next(n for n in COLLECTIONS if n in package.namelist())
        with package.open(name) as file:
            raw = file.read(MAX_UNPACKED + 1)
        if len(raw) <= MAX_UNPACKED and name.endswith("b"):
            raw = zstd.ZstdDecompressor().decompress(raw, max_length=MAX_UNPACKED + 1)
    except Exception as e:  # damaged packages raise many types
        raise broken from e
    if len(raw) > MAX_UNPACKED:
        raise too_large
    return raw


def _optional_reverse_types(db: sqlite3.Connection, tables: set[str]) -> set[int]:
    """Note type IDs for Anki's built-in Basic (optional reversed card) type."""
    found: set[int] = set()
    try:
        if {"notetypes", "fields"} <= tables:
            names = {int(ntid): str(name) for ntid, name in db.execute("SELECT id, name FROM notetypes")}
            by_type: dict[int, list[tuple[int, str]]] = defaultdict(list)
            for ntid, place, name in db.execute("SELECT ntid, ord, name FROM fields"):
                by_type[int(ntid)].append((int(place), str(name)))
            for ntid, name in names.items():
                field_names = [n.strip().lower() for _, n in sorted(by_type[ntid])]
                if name.strip().lower() == "basic (optional reversed card)" or field_names == [
                    "front",
                    "back",
                    "add reverse",
                ]:
                    found.add(ntid)
        elif "col" in tables:
            row = db.execute("SELECT models FROM col LIMIT 1").fetchone()
            models = json.loads(row[0]) if row and row[0] else {}
            if isinstance(models, dict):
                for mid, model in models.items():
                    if not isinstance(model, dict):
                        continue
                    name = str(model.get("name", "")).strip().lower()
                    flds = model.get("flds") or []
                    field_names = [str(f.get("name", "")).strip().lower() for f in flds if isinstance(f, dict)]
                    if name == "basic (optional reversed card)" or field_names == ["front", "back", "add reverse"]:
                        found.add(int(mid))
    except (sqlite3.Error, ValueError, TypeError):
        return set()
    return found


def _notes(raw: bytes) -> list[tuple[list[str], set[int], bool]]:
    """The fields of each note, which of its cards exist, and whether it is optional-reverse."""
    # A file made by someone else: in memory, without changes, tables only, and with an end.
    db = sqlite3.connect(":memory:")
    try:
        # SQLite cannot open a database in memory while its header asks for a write-ahead log.
        db.deserialize(raw[:18] + b"\x01\x01" + raw[20:])
        db.execute("PRAGMA query_only = ON")
        db.execute("PRAGMA trusted_schema = OFF")
        end = time.monotonic() + SECONDS
        db.set_progress_handler(lambda: time.monotonic() > end, 100_000)
        tables = {n for (n,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if not {"notes", "cards"} <= tables:
            raise sqlite3.DatabaseError("no notes")
        too_many = HTTPException(422, f"The file has more than {MAX_ROWS} flashcards. Split it into smaller files.")
        cards: dict[int, set[int]] = defaultdict(set)
        card_rows = 0
        for note, place in db.execute("SELECT nid, ord FROM cards LIMIT ?", (MAX_ROWS + 1,)):
            card_rows += 1
            if card_rows > MAX_ROWS:
                raise too_many
            cards[note].add(place)
        optional_reverse = _optional_reverse_types(db, tables)
        notes: list[tuple[list[str], set[int], bool]] = []
        for i, mid, fields in db.execute("SELECT id, mid, flds FROM notes ORDER BY id LIMIT ?", (MAX_ROWS + 1,)):
            if len(notes) >= MAX_ROWS:
                raise too_many
            notes.append((str(fields).split("\x1f"), cards[i], int(mid) in optional_reverse))
        return notes
    except (sqlite3.Error, OverflowError) as e:
        raise HTTPException(415, "The Anki collection could not be read. Export it again.") from e
    finally:
        db.close()


def _cloze_numbers(text: str) -> list[str]:
    numbers: set[str] = set()

    def take(m: re.Match[str]) -> str:
        numbers.add(m[1])
        return m[2]

    while (after := BLANK.sub(take, text)) != text:
        text = after
    return sorted(numbers, key=int)


def _cloze(text: str, number: str) -> tuple[str, str]:
    """The text with one of its blanks left open, and the hint of that blank."""
    hints: list[str] = []

    def fill(m: re.Match[str]) -> str:
        if m[1] != number:
            return m[2]
        hints.append(m[3] or "")
        return f"[[{m[2].replace('[', '(').replace(']', ')')}]]"

    while (after := BLANK.sub(fill, text)) != text:  # blanks can be inside each other
        text = after
    return text, next((h for h in hints if h), "")


def read(data: bytes) -> tuple[list[tuple[int, dict[str, str]]], int]:
    """The cards with the number of their note, and how many notes lost a picture or sound."""
    found: list[tuple[int, dict[str, str]]] = []
    lost = 0
    too_many = HTTPException(422, f"The file has more than {MAX_ROWS} flashcards. Split it into smaller files.")
    for number, (fields, cards, is_optional_reverse) in enumerate(_notes(_collection(data)), start=1):
        read_fields = [to_text(f) for f in fields]
        if is_optional_reverse and len(read_fields) >= 3:
            # The third field ("Add Reverse") controls whether card 1 exists; never show it as answer text.
            read_fields = read_fields[:2]
        lost += any(media for _, media in read_fields)
        texts = [text for text, _ in read_fields if text]
        cloze = next((t for t in texts if len(t) <= MAX_CLOZE_FIELD and BLANK.search(t)), None)
        if cloze:
            blanks = _cloze_numbers(cloze)
            if len(found) + len(blanks) > MAX_ROWS:
                raise too_many
            back = "\n\n".join(t for t in texts if t is not cloze)
            for blank in blanks:
                front, hint = _cloze(cloze, blank)
                found.append((number, {"kind": "cloze", "front": front, "back": back, "hint": hint[:500]}))
            continue
        # An empty question means that the picture was the question, so the rest is no card.
        front, back = read_fields[0][0], "\n\n".join(text for text, _ in read_fields[1:] if text)
        found.append((number, {"front": front, "back": back}))
        if 1 in cards and (is_optional_reverse or len(texts) == 2) and front and back:
            found.append((number, {"kind": "reverse", "front": back, "back": front}))
        if len(found) > MAX_ROWS:
            raise too_many
    return found, lost
