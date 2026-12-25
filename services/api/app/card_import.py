"""Flashcards from a CSV file, such as one saved by a spreadsheet."""

import csv
import io
import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import ValidationError
from sqlalchemy import select

from app import scheduling
from app import schemas as s
from app.auth import Db, User
from app.models import Card, Subject
from app.owned import owned
from app.routes import check_deck
from app.suggestions import same_question

router = APIRouter(tags=["cards"])
MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 2000
SHOWN = 5
HEADINGS = {
    "front": {"front", "question", "term"},
    "back": {"back", "answer", "definition"},
    "hint": {"hint"},
}


def read_rows(data: bytes) -> list[tuple[int, list[str]]]:
    """The rows that are not empty, with their line in the file."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("cp1252", "replace")  # what Excel on Windows writes by default
    if "\x00" in text:
        raise HTTPException(415, "That is not a CSV file. In a spreadsheet, choose “Save as” and then CSV.")

    def parse(delimiter: str) -> list[tuple[int, list[str]]]:
        reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
        return [(reader.line_num, [cell.strip() for cell in row]) for row in reader if any(c.strip() for c in row)]

    try:
        # Spreadsheets use a semicolon where the comma is the decimal sign. The right one splits the most rows.
        # On a tie the comma loses, because it is also common inside an answer.
        return max((parse(d) for d in "\t;,"), key=lambda rows: sum(len(row) in (2, 3) for _, row in rows))
    except csv.Error as e:
        raise HTTPException(422, "The file could not be read as CSV.") from e


def find_columns(first: list[str]) -> dict[str, int] | None:
    """Which column holds what, when the first row has headings."""
    names = [cell.casefold() for cell in first]
    found = {field: i for field, known in HEADINGS.items() for i, name in enumerate(names) if name in known}
    return found if {"front", "back"} <= found.keys() else None


@router.post("/cards/import")
def import_cards(
    user: User,
    db: Db,
    subject_id: Annotated[uuid.UUID, Form()],
    file: Annotated[UploadFile, File()],
    deck_id: Annotated[uuid.UUID | None, Form()] = None,
    save: Annotated[bool, Form()] = False,
) -> s.ImportOut:
    """Without `save` it only says what would happen. A question the subject already has is left out."""
    owned(db, Subject, subject_id, user.id)
    check_deck(db, deck_id, subject_id, user.id)
    data = file.file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "That file is over the 2 MB limit.")
    rows = read_rows(data)
    columns = find_columns(rows[0][1]) if rows else None
    if columns:
        rows = rows[1:]
    if not rows:
        raise HTTPException(422, "The file has no flashcards. Put a question and its answer in each row.")
    if len(rows) > MAX_ROWS:
        raise HTTPException(422, f"The file has more than {MAX_ROWS} rows. Split it into smaller files.")
    columns = columns or {"front": 0, "back": 1, "hint": 2}

    seen = {same_question(front) for front in db.scalars(select(Card.front).where(Card.subject_id == subject_id))}
    cards: list[s.CardContent] = []
    skipped: list[s.SkippedRow] = []
    for line, row in rows:
        values = {field: row[i] for field, i in columns.items() if i < len(row)}
        kind = "cloze" if s.BLANK.search(values.get("front", "")) else "basic"
        try:
            card = s.CardContent(kind=kind, **values)  # type: ignore[arg-type]
        except ValidationError as e:
            skipped.append(s.SkippedRow(row=line, reason=_reason(e)))
            continue
        if same_question(card.front) in seen:
            skipped.append(s.SkippedRow(row=line, reason="You already have this question."))
            continue
        seen.add(same_question(card.front))
        cards.append(card)

    if save and cards:
        now = datetime.now(UTC)
        state = scheduling.new_state(now)  # one for all, because creating it pauses for a millisecond
        db.add_all(
            Card(
                user_id=user.id,
                subject_id=subject_id,
                deck_id=deck_id,
                fsrs_state=dict(state),
                due_at=now,
                **card.model_dump(),
            )
            for card in cards
        )
        db.commit()
    return s.ImportOut(saved=save, count=len(cards), first=cards[:SHOWN], skipped=skipped)


def _reason(e: ValidationError) -> str:
    error = e.errors()[0]
    if error["type"] == "value_error":
        return str(error["ctx"]["error"])
    field = {"front": "question", "back": "answer", "hint": "hint"}.get(
        str(error["loc"][0]) if error["loc"] else "", "row"
    )
    if error["type"] == "string_too_long":
        return f"The {field} is longer than {error['ctx']['max_length']} characters."
    return f"The {field} is missing."
