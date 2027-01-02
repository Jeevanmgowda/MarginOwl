"""Flashcards that hide parts of a picture."""

import io
import logging
import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile
from pydantic import Field, TypeAdapter, ValidationError
from sqlalchemy import select

from app import convert, scheduling, storage
from app import schemas as s
from app.auth import Db, User
from app.config import get_settings
from app.models import Card, CardImage, Profile, Resource, Subject
from app.owned import owned
from app.routes import check_deck

log = logging.getLogger(__name__)
router = APIRouter(tags=["cards"])
MAX_BYTES = 10 * 1024 * 1024
SIDE = 1600  # enough for a diagram on a large screen, and small enough to keep for offline reviews
BOXES = TypeAdapter(Annotated[list[s.LabelledBox], Field(min_length=1, max_length=30)])


@router.post("/cards/image", status_code=201)
def create_image_cards(
    user: User,
    db: Db,
    subject_id: Annotated[uuid.UUID, Form()],
    file: Annotated[UploadFile, File()],
    front: Annotated[s.ShortText, Form()],
    boxes: Annotated[str, Form(max_length=20_000, description="JSON list of LabelledBox")],
    deck_id: Annotated[uuid.UUID | None, Form()] = None,
    source_resource_id: Annotated[uuid.UUID | None, Form()] = None,
    source_page: Annotated[int | None, Form(ge=1)] = None,
) -> list[s.CardOut]:
    """One card for each box, all with the same picture."""
    owned(db, Subject, subject_id, user.id)
    check_deck(db, deck_id, subject_id, user.id)
    source = owned(db, Resource, source_resource_id, user.id) if source_resource_id else None
    if source and (source_page or 0) not in range(1, (source.page_count or 0) + 1):
        raise HTTPException(422, "The source page is outside the document.")
    try:
        hidden = BOXES.validate_json(boxes)
    except ValidationError as e:
        raise HTTPException(422, "Mark 1 to 30 parts inside the picture.") from e
    raw = file.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "That picture is over the 10 MB limit.")
    try:
        if convert.kind_of(raw) != "image":
            raise convert.UnreadableDocument("Choose a JPEG, PNG or WebP picture.")
        picture = convert.open_image(raw)  # written anew, which drops the place and time that phones store in photos
    except convert.UnreadableDocument as e:
        raise HTTPException(415, str(e)) from e
    except Exception as e:  # Pillow raises many types on damaged files
        log.warning("Card picture could not be opened: %s", type(e).__name__)
        raise HTTPException(415, "That picture is damaged or too large.") from e
    picture.thumbnail((SIDE, SIDE))
    packed = io.BytesIO()
    picture.save(packed, "WEBP", quality=85)
    data = packed.getvalue()
    # The lock makes the storage limit hold when several uploads arrive at once.
    db.execute(select(Profile.id).where(Profile.id == user.id).with_for_update())
    if storage.used(db, user.id) + len(data) > get_settings().max_storage_bytes:
        raise HTTPException(413, "This picture would go over your storage limit. Delete a file first.")
    image = CardImage(id=uuid.uuid4(), user_id=user.id, subject_id=subject_id, data=data, size_bytes=len(data))
    db.add(image)
    db.flush()
    now = datetime.now(UTC)
    state = scheduling.new_state(now)
    places = [s.Box(**b.model_dump(exclude={"label"})) for b in hidden]
    cards = [
        Card(
            user_id=user.id,
            subject_id=subject_id,
            deck_id=deck_id,
            kind="image",
            front=front,
            back=box.label,
            image_id=image.id,
            picture=s.Picture(id=image.id, width=picture.width, height=picture.height, boxes=places, box=i).model_dump(
                mode="json"
            ),
            source_resource_id=source.id if source else None,
            source_title=source.title if source else "",
            source_page=source_page if source else None,
            fsrs_state=dict(state),
            due_at=now,
        )
        for i, box in enumerate(hidden)
    ]
    db.add_all(cards)
    db.commit()
    for card in cards:
        db.refresh(card)
    return [s.CardOut.model_validate(c) for c in cards]


@router.get("/card-images/{image_id}", response_class=Response)
def get_card_image(image_id: uuid.UUID, user: User, db: Db) -> Response:
    headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
    }
    return Response(owned(db, CardImage, image_id, user.id).data, media_type="image/webp", headers=headers)
