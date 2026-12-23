"""Flashcards written by AI from a student's own document. They wait for approval in a table of their own."""

import json
import re
import uuid
from collections.abc import Iterable, Iterator
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ValidationError
from sqlalchemy import select, update

from app import ai
from app import schemas as s
from app.auth import Db, User
from app.models import Card, Resource, Suggestion, UsageEvent
from app.owned import owned
from app.prompts import CARDS, LANGUAGES
from app.retrieval import Evidence, pick_quote, retrieve, sample
from app.routes import check_deck
from app.tutor import passages_block, reserve_ai

router = APIRouter(prefix="/cards/suggestions", tags=["cards"])
LISTED_FRONTS = 60
# A single backslash in the model's JSON turns \\frac or \\rho into one of these.
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f]")


class WrittenCard(s.CardContent):
    source: str


def _strings(value: Any) -> Iterator[str]:
    for item in value if isinstance(value, list) else [value]:
        if isinstance(item, str):
            yield item


def parse_items[T: BaseModel](text: str, model: type[T]) -> Iterator[T]:
    """Every complete, valid object in the reply. Prose, code fences and a cut-off last object are skipped."""
    decoder = json.JSONDecoder(strict=False)
    at = text.find("{")
    while at >= 0:
        try:
            value, end = decoder.raw_decode(text, at)
        except ValueError:
            end = at + 1
        else:
            try:
                item = model.model_validate(value)
                # Checked before validation trims the text, which would hide a control character at the start.
                if not any(CONTROL.search(x) for field in value.values() for x in _strings(field)):
                    yield item
            except ValidationError:
                pass
        at = text.find("{", end)


def same_question(front: str) -> str:
    return " ".join(front.casefold().split()).strip(" ?.!:")


def find_passages(
    db: Db, user_id: uuid.UUID, resource: Resource, body: s.PartIn, used_pages: Iterable[int | None]
) -> Evidence:
    if body.scope == "topic":
        return retrieve(db, user_id, [resource.id], body.topic)
    if body.scope == "page":
        return retrieve(db, user_id, [resource.id], "", page=body.page_number)
    chapter_of = body.page_number if body.scope == "chapter" else None
    return sample(db, user_id, resource, chapter_of_page=chapter_of, used_pages={p for p in used_pages if p})


@router.get("")
def list_suggestions(user: User, db: Db) -> list[s.SuggestionOut]:
    query = select(Suggestion).where(Suggestion.user_id == user.id).order_by(Suggestion.created_at.desc())
    return [s.SuggestionOut.model_validate(x) for x in db.scalars(query)]


@router.post("")
def suggest_cards(body: s.SuggestIn, user: User, db: Db) -> s.SuggestOut:
    resource = owned(db, Resource, body.resource_id, user.id)
    check_deck(db, body.deck_id, resource.subject_id, user.id)
    if resource.status not in ("ready", "partial"):
        raise HTTPException(409, "This document is not ready yet.")
    if not ai.configured():
        raise HTTPException(409, "Suggested cards need an AI provider, and none is configured.")
    used: list[int | None] = []
    for model in (Card, Suggestion):
        pages = select(model.source_page).where(model.user_id == user.id, model.source_resource_id == resource.id)
        used += db.scalars(pages)
    evidence = find_passages(db, user.id, resource, body, used)
    if not evidence.passages:
        return s.SuggestOut(covered=False, suggestions=[])

    fronts: list[str] = []
    for model in (Card, Suggestion):
        mine = select(model.front).where(model.user_id == user.id, model.subject_id == resource.subject_id)
        fronts += db.scalars(mine.order_by(model.created_at.desc()))
    listed = "\n".join(" ".join(f.split())[:200].replace("</existing", "< /existing") for f in fronts[:LISTED_FRONTS])
    parts = [
        f"Write up to {body.count} flashcards in {LANGUAGES[user.language]}.",
        passages_block(evidence.passages),
        f"<existing_cards>\n{listed}\n</existing_cards>",
    ]
    if body.scope == "topic":
        parts.insert(1, f"Topic: {body.topic}. Leave out passages that are not about it.")
    messages: list[Any] = [{"role": "user", "content": "\n\n".join(parts)}]

    usage_id = reserve_ai(db, user.id, "cards", cards=body.count)
    db.commit()  # releases the lock on the profile before the slow call

    usage = ai.Usage()
    created: list[Suggestion] = []
    try:
        reply = "".join(ai.stream_answer(CARDS, messages, usage))
        passages = {p.label: p for p in evidence.passages}
        seen = {same_question(f) for f in fronts}
        for card in parse_items(reply, WrittenCard):
            passage, question = passages.get(card.source), same_question(card.front)
            if passage is None or question in seen or len(created) == body.count:
                continue
            seen.add(question)
            words = [w for w in re.findall(r"[^\W_]+", f"{card.front} {card.back}".lower()) if len(w) > 3]
            created.append(
                Suggestion(
                    user_id=user.id,
                    subject_id=resource.subject_id,
                    deck_id=body.deck_id,
                    **card.model_dump(exclude={"source"}),
                    source_resource_id=resource.id,
                    source_title=resource.title,
                    source_page=passage.page_number,
                    source_quote=pick_quote(passage.content, words),
                )
            )
    except ai.AIError as e:
        raise HTTPException(502, str(e)) from e
    finally:
        # Only delivered cards count, but never zero, so failed calls cannot repeat without end.
        db.execute(
            update(UsageEvent)
            .where(UsageEvent.id == usage_id)
            .values(card_count=max(1, len(created)), input_tokens=usage.input_tokens, output_tokens=usage.output_tokens)
        )
        db.commit()
    for suggestion in created:
        db.add(suggestion)
        db.flush()  # one at a time keeps the order they were written in
    db.commit()
    for suggestion in created:
        db.refresh(suggestion)
    return s.SuggestOut(covered=True, suggestions=[s.SuggestionOut.model_validate(x) for x in created])


@router.delete("/{suggestion_id}", status_code=204)
def reject_suggestion(suggestion_id: uuid.UUID, user: User, db: Db) -> None:
    db.delete(owned(db, Suggestion, suggestion_id, user.id))
    db.commit()
