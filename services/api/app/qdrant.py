"""The few calls MarginOwl makes to Qdrant. It holds vectors and ids, and can be rebuilt from PostgreSQL at any time.

Written for the HTTP interface of Qdrant 1.21.
"""

import hashlib
import time
import uuid
from collections.abc import Iterator, Sequence
from functools import lru_cache
from typing import Any

import httpx

from app.config import get_settings
from app.models import EMBEDDING_DIMENSIONS

SEARCH_SECONDS = 1.0  # a student waits for this, so a slow server counts as one that is down
WRITE_SECONDS = 30.0
PAUSE = 30.0  # before a server that did not answer is asked again
_down_until = 0.0


class Unavailable(Exception):
    """Qdrant did not answer, or not in a way that can be used."""


@lru_cache(maxsize=4)
def _client(url: str, key: str) -> httpx.Client:
    return httpx.Client(base_url=url, headers={"api-key": key} if key else {}, timeout=WRITE_SECONDS)


def _call(method: str, path: str, body: Any = None, *, seconds: float = WRITE_SECONDS, missing_ok: bool = False) -> Any:
    settings = get_settings()
    try:
        response = _client(settings.qdrant_url, settings.qdrant_api_key).request(
            method, path, json=body, timeout=seconds
        )
        if missing_ok and response.status_code == 404:
            return None
        response.raise_for_status()
        return response.json()["result"]
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as e:
        # The address and the reply stay out of the message, because either can hold ids.
        raise Unavailable(type(e).__name__) from None


def collection() -> str:
    """A new model, size or measure of distance gets its own collection, because their vectors cannot be compared."""
    settings = get_settings()
    # Short, because Qdrant makes a folder of it, and Windows cannot open files with very long paths.
    model = hashlib.sha256(settings.embedding_model.encode()).hexdigest()[:8]
    return f"{settings.qdrant_prefix}-{EMBEDDING_DIMENSIONS}-cosine-{model}"


def collections() -> list[str]:
    """Every collection of this installation, those of earlier models included."""
    prefix = f"{get_settings().qdrant_prefix}-"
    return sorted(c["name"] for c in _call("GET", "/collections")["collections"] if c["name"].startswith(prefix))


def _confirm(result: Any) -> None:
    if not isinstance(result, dict) or result.get("status") != "completed":
        raise Unavailable("unconfirmed")


def ensure() -> None:
    name = collection()
    if _call("GET", f"/collections/{name}", missing_ok=True) is None:
        body = {
            "vectors": {"size": EMBEDDING_DIMENSIONS, "distance": "Cosine"},
            # No search ever covers several students, so each gets an own graph and there is none for everybody.
            "hnsw_config": {"m": 0, "payload_m": 16},
        }
        _call("PUT", f"/collections/{name}", body)
    for field, schema in (("user_id", {"type": "keyword", "is_tenant": True}), ("resource_id", {"type": "keyword"})):
        _confirm(_call("PUT", f"/collections/{name}/index?wait=true", {"field_name": field, "field_schema": schema}))


def upsert(
    user_id: uuid.UUID, resource_id: uuid.UUID, generation: int, points: list[tuple[uuid.UUID, list[float]]]
) -> None:
    payload = {"user_id": str(user_id), "resource_id": str(resource_id), "generation": generation}
    body = {"points": [{"id": str(chunk_id), "vector": vector, "payload": payload} for chunk_id, vector in points]}
    _confirm(_call("PUT", f"/collections/{collection()}/points?wait=true", body))


def _of(resource_id: uuid.UUID) -> dict[str, Any]:
    return {"must": [{"key": "resource_id", "match": {"value": str(resource_id)}}]}


def prune(resource_id: uuid.UUID, generation: int) -> None:
    """Removes what an earlier version of the document left behind."""
    keep = {"key": "generation", "match": {"value": generation}}
    body = {"filter": _of(resource_id) | {"must_not": [keep]}}
    _confirm(_call("POST", f"/collections/{collection()}/points/delete?wait=true", body))


def purge(resource_id: uuid.UUID) -> int:
    """Removes a document from every collection. Returns how many of its vectors were still there."""
    found = 0
    for name in collections():
        if n := count(resource_id, name):
            found += n
            _confirm(_call("POST", f"/collections/{name}/points/delete?wait=true", {"filter": _of(resource_id)}))
    return found


def count(resource_id: uuid.UUID, name: str | None = None) -> int:
    body = {"filter": _of(resource_id), "exact": True}
    result = _call("POST", f"/collections/{name or collection()}/points/count", body, missing_ok=True)
    return int(result["count"]) if result else 0


def search(
    user_id: uuid.UUID,
    resource_ids: Sequence[uuid.UUID],
    chunk_ids: Sequence[uuid.UUID] | None,
    vector: list[float],
    limit: int,
) -> list[uuid.UUID]:
    """Suggestions only. The caller has to check every id in PostgreSQL."""
    global _down_until
    if not resource_ids or chunk_ids is not None and not chunk_ids:
        return []
    if time.monotonic() < _down_until:
        raise Unavailable("paused")
    must: list[dict[str, Any]] = [
        {"key": "user_id", "match": {"value": str(user_id)}},
        {"key": "resource_id", "match": {"any": [str(r) for r in resource_ids]}},
    ]
    if chunk_ids is not None:
        must.append({"has_id": [str(c) for c in chunk_ids]})
    body = {"query": vector, "limit": limit, "filter": {"must": must}, "params": {"hnsw_ef": 128}}
    try:
        result = _call("POST", f"/collections/{collection()}/points/query", body, seconds=SEARCH_SECONDS)
        return [uuid.UUID(str(p["id"])) for p in result["points"]]
    except (Unavailable, ValueError, KeyError, TypeError) as e:
        _down_until = time.monotonic() + PAUSE
        raise Unavailable(type(e).__name__) from None


def points(name: str) -> Iterator[list[tuple[uuid.UUID, uuid.UUID]]]:
    """All chunk and document ids of a collection, in parts."""
    after = None
    while True:
        body = {"limit": 1000, "with_payload": ["resource_id"], "with_vector": False, "offset": after}
        result = _call("POST", f"/collections/{name}/points/scroll", body)
        try:
            yield [(uuid.UUID(str(p["id"])), uuid.UUID(p["payload"]["resource_id"])) for p in result["points"]]
        except (ValueError, KeyError, TypeError) as e:
            raise Unavailable(type(e).__name__) from None
        after = result.get("next_page_offset")
        if after is None:
            return


def drop(name: str) -> None:
    if not name.startswith(f"{get_settings().qdrant_prefix}-"):
        raise ValueError("Not a collection of this installation")
    _call("DELETE", f"/collections/{name}")


def wait_until_ready(seconds: float = 120) -> float:
    """New points are searched one by one until Qdrant has built its index. Only measurements need to wait for that."""
    started = time.monotonic()
    while time.monotonic() - started < seconds:
        if _call("GET", f"/collections/{collection()}")["status"] == "green":
            break
        time.sleep(0.5)
    return time.monotonic() - started
