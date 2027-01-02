"""Private file storage. Files are only ever served through the API after an ownership check."""

import httpx

from app.config import get_settings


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
