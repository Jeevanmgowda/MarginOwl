"""Finds stored files that no document belongs to, for example after a crash. Run with: python -m app.orphans [--yes]"""

import argparse
import sys
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import storage
from app.db import SessionLocal
from app.models import Resource

# An upload saves its file before its row, and a conversion puts a new file in place while the old one is still used.
SETTLED = timedelta(days=1)


def find(db: Session) -> list[str]:
    before = datetime.now(UTC) - SETTLED
    files = [key for key, changed in storage.files() if changed < before]
    known = set(db.scalars(select(Resource.storage_key)))  # after the files, so that no new upload is missed
    if files and not known:
        sys.exit("The database has no documents, but there are files. This looks like the wrong database. Stopped.")
    return [key for key in files if key not in known]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--yes", action="store_true", help="delete them. This cannot be undone")
    args = parser.parse_args()
    with SessionLocal() as db:
        lost = find(db)
    for key in lost:
        print(key)
        if args.yes:
            storage.delete(key)
    print(f"{len(lost)} files without a document" + (" deleted." if args.yes else ". Delete them with --yes."))


if __name__ == "__main__":
    main()
