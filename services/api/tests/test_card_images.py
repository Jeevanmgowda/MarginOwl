import io
import json
import uuid

from PIL import Image
from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import CardImage
from tests.conftest import new_subject

BOXES = [{"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.1, "label": "Nucleus"}, {"x": 0.5, "y": 0.5, "w": 0.3, "h": 0.2}]


def png(size=(2000, 1000)):
    out = io.BytesIO()
    Image.new("RGB", size, "white").save(out, "PNG")
    return out.getvalue()


def add_picture(client, subject, boxes=BOXES, data=None, **extra):
    form = {"subject_id": subject, "front": "Name this part", "boxes": json.dumps(boxes), **extra}
    return client.post("cards/image", data=form, files={"file": ("cell.png", data or png(), "image/png")})


def images(client):
    me = uuid.UUID(client.get("me").json()["id"])
    with SessionLocal() as db:
        return db.scalar(select(func.count()).select_from(CardImage).where(CardImage.user_id == me))


def test_each_hidden_part_becomes_a_card_with_the_same_picture(client, other_client):
    subject = new_subject(client)
    r = add_picture(client, subject)
    assert r.status_code == 201, r.text
    first, second = r.json()
    assert (first["kind"], first["back"], second["back"]) == ("image", "Nucleus", "")
    assert first["picture"]["id"] == second["picture"]["id"]
    assert [c["picture"]["box"] for c in (first, second)] == [0, 1]
    assert (first["picture"]["width"], first["picture"]["height"]) == (1600, 800)
    assert client.get("reviews/due").json()["total"] == 2
    picture = f"card-images/{first['picture']['id']}"
    shown = client.get(picture)
    assert shown.headers["content-type"] == "image/webp"
    assert Image.open(io.BytesIO(shown.content)).size == (1600, 800)
    assert other_client.get(picture).status_code == 404
    assert client.get("usage").json()["storage_bytes"] == len(shown.content)

    edit = {"kind": "image", "front": "What is this?", "back": "", "hint": "", "choices": [], "deck_id": None}
    edited = client.put(f"cards/{first['id']}", json=edit).json()
    assert (edited["front"], edited["picture"]) == ("What is this?", first["picture"])
    assert client.put(f"cards/{first['id']}", json={**edit, "kind": "basic", "back": "A"}).status_code == 422

    client.delete(f"cards/{first['id']}")
    assert images(client) == 1  # the other card still needs it
    client.delete(f"cards/{second['id']}")
    assert images(client) == 0


def test_the_picture_goes_with_its_subject(client):
    subject = new_subject(client)
    add_picture(client, subject)
    assert client.delete(f"subjects/{subject}").status_code == 204
    assert images(client) == 0


def test_pictures_that_cannot_be_used(client, settings):
    subject = new_subject(client)
    outside = [{"x": 0.9, "y": 0, "w": 0.5, "h": 0.1}]
    assert add_picture(client, subject, outside).status_code == 422
    assert add_picture(client, subject, []).status_code == 422
    assert add_picture(client, subject, data=b"%PDF-1.4").status_code == 415
    assert add_picture(client, subject, data=png()[:60]).status_code == 415
    settings(max_storage_bytes=10)
    assert add_picture(client, subject).status_code == 413
    # An ordinary card, such as one written by AI, cannot claim to have a picture.
    body = {"subject_id": subject, "front": "Q", "back": "A", "kind": "image"}
    assert client.post("cards", json=body).status_code == 422
    assert client.get("cards").json() == [] and images(client) == 0


def test_a_picture_from_a_page_keeps_its_source(client, book):
    source = {"source_resource_id": book["id"], "source_page": 85}
    [card] = add_picture(client, book["subject_id"], BOXES[:1], **source).json()
    assert (card["source_title"], card["source_page"]) == ("OS Textbook.pdf", 85)
    assert add_picture(client, book["subject_id"], **{**source, "source_page": 101}).status_code == 422
