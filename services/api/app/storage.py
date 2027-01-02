"""Private file storage. Files are only ever served through the API after an ownership check."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import CardImage, Resource


def used(db: Session, user_id: uuid.UUID) -> int:
    """Bytes of a student's documents and card pictures."""
    return sum(
        db.scalar(select(func.coalesce(func.sum(t.size_bytes), 0)).where(t.user_id == user_id)) or 0
        for t in (Resource, CardImage)
    )


def _object_url(key: str) -> str:
    s = get_settings()
    return f"{s.supabase_url}/storage/v1/object/{s.storage_bucket}/{key}"


def _headers() -> dict[str, str]:
    key = get_settings().supabase_service_role_key
    return {"Authorization": f"Bearer {key}", "apikey": key}


def save(key: str, data: bytes) -> None:
    s = get_settings()
    if s.storage_backend == "local":
        path = s.storage_dir / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return
    headers = _headers() | {"Content-Type": "application/pdf" if key.endswith(".pdf") else "application/octet-stream"}
    httpx.post(_object_url(key), content=data, headers=headers, timeout=60).raise_for_status()


def read(key: str) -> bytes:
    s = get_settings()
    if s.storage_backend == "local":
        return (s.storage_dir / key).read_bytes()
    return httpx.get(_object_url(key), headers=_headers(), timeout=60).raise_for_status().content


def delete(key: str) -> None:
    s = get_settings()
    if s.storage_backend == "local":
        (s.storage_dir / key).unlink(missing_ok=True)
        return
    response = httpx.delete(_object_url(key), headers=_headers(), timeout=30)
    if response.status_code != 404:
        response.raise_for_status()


def files() -> Iterator[tuple[str, datetime]]:
    """Every stored file, and when it was written."""
    s = get_settings()
    if s.storage_backend == "local":
        for path in s.storage_dir.glob("*/*"):
            if path.is_file():
                yield path.relative_to(s.storage_dir).as_posix(), datetime.fromtimestamp(path.stat().st_mtime, UTC)
        return
    for folder, _ in _listed(""):
        for name, changed in _listed(f"{folder}/"):
            if changed:
                yield f"{folder}/{name}", datetime.fromisoformat(changed)


def _listed(prefix: str) -> Iterator[tuple[str, str | None]]:
    """Names in a folder of the bucket. A folder has no date."""
    s = get_settings()
    url, page, offset = f"{s.supabase_url}/storage/v1/object/list/{s.storage_bucket}", 1000, 0
    while True:
        body = {"prefix": prefix, "limit": page, "offset": offset, "sortBy": {"column": "name", "order": "asc"}}
        found = httpx.post(url, json=body, headers=_headers(), timeout=60).raise_for_status().json()
        for item in found:
            yield item["name"], item.get("created_at")
        if len(found) < page:
            return
        offset += page
