"""Resource-aware explanations, streamed as Server-Sent Events."""

import json
import logging
import re
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, update

from app import ai
from app.auth import Db, User
from app.citations import MARKER, CitationFilter
from app.config import get_settings
from app.db import SessionLocal
from app.models import AiControl, Conversation, Message, MessageCitation, Profile, Resource, UsageEvent
from app.owned import owned
from app.prompts import GENERAL, LANGUAGES, MODES, SYSTEM
from app.retrieval import Evidence, Passage, retrieve
from app.schemas import CitationOut, ConversationOut, ExplainIn, MessageOut

log = logging.getLogger(__name__)
router = APIRouter(tags=["tutor"])
HISTORY_MESSAGES = 6


def start_of_today() -> datetime:
    return datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)


def used_today(db: Db, user_id: uuid.UUID) -> tuple[int, int, int]:
    """AI answers, suggested cards and quizzes since midnight UTC."""
    answers, cards, quizzes = db.execute(
        select(
            func.count().filter(UsageEvent.kind == "answer"),
            func.coalesce(func.sum(UsageEvent.card_count).filter(UsageEvent.kind == "cards"), 0),
            func.count().filter(UsageEvent.kind == "quiz"),
        ).where(UsageEvent.user_id == user_id, UsageEvent.created_at >= start_of_today())
    ).one()
    return answers, cards, quizzes


def passages_block(passages: list[Passage]) -> str:
    def attr(text: str) -> str:
        return re.sub(r'["<>\n]', " ", text)

    items = "\n".join(
        f'<passage id="{p.label}" source="{attr(p.resource_title)}" page="{p.page_number}" '
        f'section="{attr(p.heading)}">\n{p.content.replace("</passage", "< /passage")}\n</passage>'
        for p in passages
    )
    return f"<passages>\n{items}\n</passages>"


def token_ceiling(control: AiControl | None) -> int:
    if control and control.monthly_token_ceiling is not None:
        return control.monthly_token_ceiling
    return get_settings().monthly_token_ceiling


def reserve_ai(
    db: Db, user_id: uuid.UUID, kind: Literal["answer", "cards", "quiz"] = "answer", cards: int = 0
) -> uuid.UUID:
    """Count an answer, some cards or a quiz before calling the provider, so parallel requests cannot pass the limit."""
    s = get_settings()
    blocked = db.scalar(select(Profile.ai_blocked).where(Profile.id == user_id).with_for_update())
    control = db.get(AiControl, 1)
    if blocked or (control and control.paused):
        who = "for your account" if blocked else "for everyone"
        raise HTTPException(403, f"AI is paused {who} right now. Your documents and flashcards still work.")
    today = start_of_today()
    answers, suggested, quizzes = used_today(db, user_id)
    if kind == "cards" and suggested + cards > s.daily_ai_cards:
        left = max(0, s.daily_ai_cards - suggested)
        raise HTTPException(429, f"You can ask for {left} more suggested cards today. Writing your own has no limit.")
    if kind == "quiz" and quizzes >= s.daily_ai_quizzes:
        raise HTTPException(
            429, f"You have made today's {s.daily_ai_quizzes} quizzes. You can still take the ones you have."
        )
    if kind == "answer" and answers >= s.daily_ai_responses:
        raise HTTPException(
            429,
            f"You have used today's {s.daily_ai_responses} AI answers. Your documents and flashcards still work.",
        )
    tokens = db.scalar(
        select(func.coalesce(func.sum(UsageEvent.input_tokens + UsageEvent.output_tokens), 0)).where(
            UsageEvent.created_at >= today.replace(day=1)
        )
    )
    if (tokens or 0) >= token_ceiling(control):
        raise HTTPException(429, "MarginOwl has reached its AI budget for this month.")
    event = UsageEvent(
        user_id=user_id,
        kind=kind,
        card_count=cards,
        provider=s.ai_provider,
        model=ai.model_name(),
    )
    db.add(event)
    db.flush()
    return event.id


def save_usage(usage_id: uuid.UUID | None, usage: ai.Usage) -> None:
    with SessionLocal() as db:
        db.execute(
            update(UsageEvent)
            .where(UsageEvent.id == usage_id)
            .values(input_tokens=usage.input_tokens, output_tokens=usage.output_tokens)
        )
        db.commit()


def build_prompt(body: ExplainIn, evidence: Evidence, history: list[Message]) -> tuple[str, list[dict[str, str]]]:
    general = body.allow_general_knowledge
    parts = [f"Style: {MODES[body.mode]}", f"Answer in {LANGUAGES[body.language]}."]
    system = SYSTEM + ("\n\n" + GENERAL if general else "")
    if not general:
        parts.append(passages_block(evidence.passages))
        if evidence.missing_terms:
            words = ", ".join(evidence.missing_terms)
            parts.append(
                f"These words from the question appear nowhere in the material: {words}. "
                "If one of them is the actual topic, the material does not cover the question."
            )
    if body.selected_text:
        parts.append(f"<selected_text>\n{body.selected_text.replace('</selected', '< /selected')}\n</selected_text>")
    parts.append(f"Question: {body.question}")
    # Old citation ids mean nothing in this request, so they are removed from the history.
    messages = [{"role": m.role, "content": MARKER.sub("", m.content)} for m in history if m.content]
    return system, [*messages, {"role": "user", "content": "\n\n".join(parts)}]


def sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def citation(p: Passage) -> CitationOut:
    return CitationOut.model_validate(p)


def save_answer(
    conversation_id: uuid.UUID, content: str, evidence_label: str, evidence: Evidence, labels: list[str]
) -> MessageOut:
    cited = [p for p in evidence.passages if p.label in labels]
    with SessionLocal() as db:
        message = Message(
            conversation_id=conversation_id,
            role="assistant",
            content=content,
            evidence=evidence_label,
            missing_terms=evidence.missing_terms,
        )
        db.add(message)
        db.flush()
        db.add_all(
            MessageCitation(
                message_id=message.id,
                label=p.label,
                chunk_id=p.chunk_id,
                resource_id=p.resource_id,
                resource_title=p.resource_title,
                page_number=p.page_number,
                heading=p.heading,
                quote=p.quote,
            )
            for p in cited
        )
        db.commit()
        return MessageOut(
            id=message.id,
            role="assistant",
            content=content,
            evidence=evidence_label,  # type: ignore[arg-type]
            missing_terms=evidence.missing_terms,
            citations=[citation(p) for p in cited],
        )


@router.post(
    "/tutor/explain",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "Events: start, delta, done, error"}},
)
def explain(body: ExplainIn, user: User, db: Db) -> StreamingResponse:
    resource = owned(db, Resource, body.resource_id, user.id)
    if resource.status not in ("ready", "partial"):
        raise HTTPException(409, "This document is not ready to search yet.")
    if body.scope in ("page", "chapter", "selection") and body.page_number is None:
        raise HTTPException(422, "page_number is required for this scope.")
    if body.allow_general_knowledge and not ai.configured():
        raise HTTPException(409, "General-knowledge answers need an AI provider, and none is configured.")

    history: list[Message] = []
    is_retry = False
    if body.conversation_id:
        conversation = owned(db, Conversation, body.conversation_id, user.id)
        if conversation.resource_id != resource.id:
            raise HTTPException(409, "That conversation belongs to another document.")
        recent = db.scalars(
            select(Message)
            .where(Message.conversation_id == conversation.id)
            .order_by(Message.created_at.desc())
            .limit(HISTORY_MESSAGES)
        )
        history = list(recent)[::-1]
        # Asking again after a failed or stopped answer continues the same question instead of repeating it.
        if history and history[-1].role == "user" and history[-1].content == body.question:
            history.pop()
            is_retry = True
    else:
        conversation = Conversation(user_id=user.id, subject_id=resource.subject_id, resource_id=resource.id)

    ids = [resource.id]
    if body.scope == "subject":
        ids = list(
            db.scalars(
                select(Resource.id).where(
                    Resource.user_id == user.id,
                    Resource.subject_id == resource.subject_id,
                    Resource.status.in_(["ready", "partial"]),
                )
            )
        )
    evidence = Evidence("none")
    if not body.allow_general_knowledge:
        evidence = retrieve(
            db,
            user.id,
            ids,
            body.question,
            page=body.page_number if body.scope in ("page", "selection") else None,
            chapter_of_page=body.page_number if body.scope == "chapter" else None,
            selected_text=body.selected_text,
            previous_question=next((m.content for m in reversed(history) if m.role == "user"), ""),
        )

    call_ai = ai.configured() and (body.allow_general_knowledge or evidence.status != "none")
    usage_id = reserve_ai(db, user.id) if call_ai else None
    if conversation not in db:
        db.add(conversation)
        db.flush()
    if not is_retry:
        db.add(Message(conversation_id=conversation.id, role="user", content=body.question))
    db.commit()
    conversation_id = conversation.id
    system, messages = build_prompt(body, evidence, history)
    db.close()  # release the connection before the slow AI stream runs

    def events() -> Iterator[str]:
        yield sse(
            "start",
            {
                "conversation_id": str(conversation_id),
                "citations": [citation(p).model_dump(mode="json") for p in evidence.passages],
            },
        )
        if not call_ai:
            label = "insufficient" if evidence.status == "none" else "passages"
            # A model can judge whether the rest of a chapter is relevant. Without one, show only direct matches.
            shown = [p.label for p in evidence.passages if not p.heading_only] or [p.label for p in evidence.passages]
            answer = save_answer(conversation_id, "", label, evidence, shown)
            yield sse("done", answer.model_dump(mode="json"))
            return

        usage = ai.Usage()
        checker = CitationFilter({p.label for p in evidence.passages})
        text = ""
        try:
            for piece in ai.stream_answer(system, messages, usage):
                if out := checker.feed(piece):
                    text += out
                    yield sse("delta", out)
            if rest := checker.flush():
                text += rest
                yield sse("delta", rest)
            if not text.strip():
                raise ai.AIError("The AI provider returned an empty answer. Try again.")
            if body.allow_general_knowledge:
                label = "general"
            elif checker.insufficient or not checker.used:
                label = "insufficient"
            else:
                label = "supported" if evidence.status == "strong" else "weak"
            answer = save_answer(conversation_id, text.strip(), label, evidence, checker.used)
            yield sse("done", answer.model_dump(mode="json"))
        except ai.AIError as e:
            yield sse("error", {"message": str(e)})
        except Exception:
            log.exception("Explanation failed")
            yield sse("error", {"message": "Something went wrong while answering. Try again."})
        finally:
            save_usage(usage_id, usage)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/resources/{resource_id}/conversation")
def latest_conversation(resource_id: uuid.UUID, user: User, db: Db) -> ConversationOut:
    owned(db, Resource, resource_id, user.id)
    conversation_id = db.scalar(
        select(Conversation.id)
        .where(Conversation.resource_id == resource_id, Conversation.user_id == user.id)
        .order_by(Conversation.created_at.desc())
        .limit(1)
    )
    if conversation_id is None:
        return ConversationOut(id=None, messages=[])
    rows = list(
        db.scalars(select(Message).where(Message.conversation_id == conversation_id).order_by(Message.created_at))
    )
    citations: dict[uuid.UUID, list[CitationOut]] = {}
    for c in db.scalars(select(MessageCitation).where(MessageCitation.message_id.in_([m.id for m in rows]))):
        citations.setdefault(c.message_id, []).append(CitationOut.model_validate(c))
    messages = []
    for m in rows:
        out = MessageOut(
            id=m.id,
            role=m.role,  # type: ignore[arg-type]
            content=m.content,
            evidence=m.evidence,  # type: ignore[arg-type]
            missing_terms=m.missing_terms,
            citations=sorted(citations.get(m.id, []), key=lambda c: int(c.label[1:])),
        )
        messages.append(out)
    return ConversationOut(id=conversation_id, messages=messages)
