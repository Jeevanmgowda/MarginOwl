"""The two packages were exported with Anki's own library, in its new format and in the one for older versions."""

import io
import sqlite3
import zipfile
from pathlib import Path

import pytest

from app import anki
from tests.conftest import new_subject
from tests.test_card_tools import send

FIXTURES = Path(__file__).parent / "fixtures"


def package(**files: bytes) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name, data in files.items():
            z.writestr(name.replace("_", "."), data)
    return out.getvalue()


def collection(*notes: str, schema: str = "create table notes (id integer, mid integer, flds text)") -> bytes:
    db = sqlite3.connect(":memory:")
    db.execute(schema)
    db.execute("create table cards (nid integer, ord integer)")
    if "table notes" in schema:
        cols = [row[1] for row in db.execute("pragma table_info(notes)")]
        if "mid" in cols:
            db.executemany("insert into notes (id, mid, flds) values (?, 1, ?)", enumerate(notes))
        else:
            db.executemany("insert into notes (id, flds) values (?, ?)", enumerate(notes))
    db.commit()
    return db.serialize()


@pytest.mark.parametrize("name", ["anki-new.apkg", "anki-old.apkg"])
def test_a_package_from_anki(client, name):
    subject = new_subject(client)
    data = (FIXTURES / name).read_bytes()
    preview = send(client, subject, data, save=False).json()
    assert client.get("cards").json() == []
    saved = send(client, subject, data).json()
    assert (preview["count"], saved["count"]) == (6, 6)
    assert "2 notes" in saved["note"] and "start as new" in saved["note"]
    assert saved["skipped"] == [{"row": 4, "reason": "The question is missing."}]  # it was only a picture
    cards = {c["front"]: c for c in client.get("cards").json()}
    assert cards["What is a cell?"]["back"] == "The unit of life.\nFound in all organisms & plants"
    assert (cards["Energy carrier"]["kind"], cards["Energy carrier"]["back"]) == ("reverse", "ATP")
    first = cards["The [[nucleus]] holds DNA."]
    assert (first["kind"], first["hint"], first["back"]) == ("cloze", "organelle", "extra")
    assert cards["The nucleus holds [[DNA]]."]["hint"] == ""
    assert cards["Energy is $E=mc^2$"]["back"] == "yes"
    assert send(client, subject, data).json()["count"] == 0


def test_markup_becomes_plain_text():
    html = "<style>b{}</style>A<script>alert(1)</script><ul><li>one<li>two</ul>&lt;b&gt;[latex]$x$[/latex]"
    assert anki.to_text(html) == ("A\n- one\n- two<b>$x$", False)
    assert anki._cloze("{{c1::outer {{c2::inner}}}} [x]", "1")[0] == "[[outer inner]] [x]"


def test_packages_that_cannot_be_used(client, monkeypatch):
    subject = new_subject(client)
    assert send(client, subject, package(other=b"x")).status_code == 415
    assert send(client, subject, package(collection_anki2=b"not a database")).status_code == 415
    assert send(client, subject, package(collection_anki21b=b"not compressed")).status_code == 415
    assert send(client, subject, package(collection_anki2=collection())).status_code == 422
    # A view could make reading it endless.
    view = collection(schema="create view notes as select 1 as id, 1 as mid, 'Q' as flds")
    assert send(client, subject, package(collection_anki2=view)).status_code == 415
    monkeypatch.setattr(anki, "MAX_UNPACKED", 1000)
    assert send(client, subject, package(collection_anki2=collection("Q\x1fA"))).status_code == 413
    assert send(client, subject, (FIXTURES / "anki-new.apkg").read_bytes()).status_code == 413
