"""Write the API's OpenAPI document for the TypeScript client. Needs no running services."""

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("MARGINOWL_DEV_AUTH_SECRET", "only-used-to-import-the-app-0123456789")
sys.path.insert(0, str(ROOT / "services" / "api"))

from app.main import app  # noqa: E402

target = ROOT / "packages" / "api-client" / "openapi.json"
target.write_text(json.dumps(app.openapi(), indent=2) + "\n", encoding="utf-8", newline="\n")
