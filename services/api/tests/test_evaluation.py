"""Does search find the right page, and stay silent when the answer is not there? See evals/README.md."""

import io
import json
import os
import uuid
from pathlib import Path

import pytest
from pypdf import PdfReader

from app.db import SessionLocal
from app.retrieval import MAX_PASSAGES, retrieve
from tests.conftest import new_subject, upload
from tests.pdfs import make_pdf

EVALS = Path(__file__).parents[1] / "evals"
SAMPLE = EVALS.parents[2] / "apps/web/public/sample/operating-systems-sample.pdf"
OWN = os.environ.get("EVAL_DIR")  # a folder of your own documents and questions


def load(folder: Path) -> list[tuple[Path, dict]]:
    return [(path, json.loads(path.read_text(encoding="utf-8"))) for path in sorted(folder.glob("*.json"))]


def evaluate(client, folder: Path) -> dict[str, list[bool]]:
    results: dict[str, list[bool]] = {}
    user_id = uuid.UUID(client.get("me").json()["id"])
    for path, spec in load(folder):
        data = (folder / spec["pdf"]).read_bytes() if "pdf" in spec else make_pdf(spec["pages"])
        created = upload(client, new_subject(client, path.stem), data, f"{path.stem}.pdf")
        resource = client.get(f"resources/{created.json()['id']}").json()
        assert resource["status"] in ("ready", "partial"), resource["status_detail"]

        ids = [uuid.UUID(resource["id"])]

        def search(question, ids=ids):
            with SessionLocal() as db:
                evidence = retrieve(db, user_id, ids, question)
            return [p.page_number for p in evidence.passages], evidence.status

        for kind in ("direct", "paraphrase"):
            for question, pages in spec.get(kind, []):
                found, _ = search(question)
                results.setdefault(f"{kind}: page in top 8", []).append(bool(set(found) & set(pages)))
                results.setdefault(f"{kind}: page first", []).append(bool(found) and found[0] in pages)
                if not set(found) & set(pages):
                    print(f"MISSED  {path.stem}: {question} (wanted {pages}, found {found})")
        for question in spec.get("unsupported", []):
            found, status = search(question)
            results.setdefault("unsupported: nothing found", []).append(status == "none")
            results.setdefault("unsupported: not called strong", []).append(status != "strong")
            if status != "none":
                print(f"OFFERED {path.stem}: {question} ({status}, pages {found})")
    for name, values in results.items():
        print(f"{name:32} {sum(values):3} of {len(values):3}  {sum(values) / len(values):4.0%}")
    return results


def test_built_in_set(client):
    results = evaluate(client, EVALS)
    share = {name: sum(values) / len(values) for name, values in results.items()}
    assert MAX_PASSAGES == 8  # what "top 8" means below
    assert sum(len(v) for name, v in results.items() if name.endswith(("top 8", "found"))) == 102
    # Floors against regressions, a little under today's scores. The release targets are in evals/README.md.
    assert share["direct: page in top 8"] >= 0.95
    assert share["paraphrase: page in top 8"] >= 0.75
    assert share["unsupported: nothing found"] >= 0.55
    assert share["unsupported: not called strong"] >= 0.95


@pytest.mark.skipif(not OWN, reason="set EVAL_DIR to a folder with your own questions")
def test_own_documents(client):
    evaluate(client, Path(OWN or ""))


def test_sample_document_is_up_to_date():
    spec = json.loads((EVALS / "operating-systems.json").read_text(encoding="utf-8"))
    fresh = make_pdf(spec["pages"])
    if os.environ.get("UPDATE_SAMPLE"):
        SAMPLE.write_bytes(fresh)
    actual = [page.extract_text() or "" for page in PdfReader(str(SAMPLE)).pages]
    expected = [page.extract_text() or "" for page in PdfReader(io.BytesIO(fresh)).pages]
    assert actual == expected
