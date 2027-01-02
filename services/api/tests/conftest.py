import os
import secrets
import tempfile
import uuid
from pathlib import Path

import psycopg
import pytest

# The settings must exist before anything imports the app.
if url := os.environ.get("TEST_DATABASE_URL"):
    admin_url = url
else:
    import logging

    import pixeltable_pgserver

    logging.getLogger("pixeltable_pgserver").setLevel(logging.WARNING)

    data_dir = Path.home() / ".marginowl" / "test-postgres"
    data_dir.parent.mkdir(exist_ok=True)
    admin_url = pixeltable_pgserver.get_server(data_dir).get_uri()

DB_NAME = f"marginowl_test_{uuid.uuid4().hex[:8]}"
base, _, _ = admin_url.rpartition("/")
for name in [k for k in os.environ if k.startswith("MARGINOWL_")]:
    del os.environ[name]
os.environ |= {
    "MARGINOWL_DATABASE_URL": f"{base}/{DB_NAME}".replace("postgresql://", "postgresql+psycopg://", 1),
    "MARGINOWL_DEV_AUTH_SECRET": secrets.token_hex(32),
    "MARGINOWL_STORAGE_DIR": tempfile.mkdtemp(prefix="marginowl-test-"),
    "MARGINOWL_AI_PROVIDER": "none",
    "MARGINOWL_SIGN_INS_PER_MINUTE": "1000000",  # every test signs in from the same address
    "MARGINOWL_TESSERACT_CMD": "off",  # the tests that need it turn it on
}

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import worker  # noqa: E402
from app.config import Settings, get_settings  # noqa: E402
from app.db import engine  # noqa: E402
from app.main import app  # noqa: E402
from tests.pdfs import textbook  # noqa: E402

Settings.model_config["env_file"] = None  # a developer's .env must not change test results
get_settings.cache_clear()


@pytest.fixture(scope="session", autouse=True)
def database():
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(f"create database {DB_NAME}")
    command.upgrade(Config(Path(__file__).parents[1] / "alembic.ini"), "head")
    yield
    engine.dispose()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(f"drop database {DB_NAME} with (force)")


@pytest.fixture
def settings(monkeypatch):
    """Change settings for one test: settings(ai_provider="demo")"""

    def change(**values):
        for key, value in values.items():
            monkeypatch.setattr(get_settings(), key, value)

    return change


@pytest.fixture(autouse=True)
def run_jobs_inline(monkeypatch):
    """Process uploads during the request. The real queue is covered by the browser test."""
    from app import ingest

    monkeypatch.setattr(worker, "enqueue", lambda resource_id: ingest.process(resource_id) or True)


def sign_in(email: str) -> TestClient:
    client = TestClient(app)
    assert client.post("/api/v1/auth/dev", json={"email": email}).status_code == 204
    client.base_url = "http://testserver/api/v1/"
    return client


@pytest.fixture
def client():
    return sign_in(f"{uuid.uuid4().hex}@example.com")


@pytest.fixture
def other_client():
    return sign_in(f"{uuid.uuid4().hex}@example.com")


def new_subject(client, name="Operating Systems") -> str:
    r = client.post("subjects", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def upload(client, subject_id, data, name="notes.pdf"):
    return client.post("resources", data={"subject_id": subject_id}, files={"file": (name, data, "application/pdf")})


@pytest.fixture(scope="session")
def textbook_pdf():
    return textbook()


@pytest.fixture
def book(client, textbook_pdf):
    """A processed 100-page PDF whose only mention of deadlocks is on page 85."""
    subject = new_subject(client)
    r = upload(client, subject, textbook_pdf, "OS Textbook.pdf")
    assert r.status_code == 201, r.text
    return client.get(f"resources/{r.json()['id']}").json()
