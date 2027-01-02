"""How many requests are taken in a minute, and how large one may be."""

import threading
import time
import uuid
from collections import Counter

from fastapi import Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import get_settings

_lock = threading.Lock()
_counts: Counter[str] = Counter()
_minute = 0


def _count(key: str, limit: int) -> None:
    global _minute
    with _lock:
        now = time.time()
        if _minute != (minute := int(now // 60)):
            _counts.clear()  # so that it never grows for more than a minute
            _minute = minute
        _counts[key] += 1
        over = _counts[key] > limit
    if over:
        wait = 60 - int(now % 60)
        raise HTTPException(429, "Too many requests. Wait a minute and try again.", headers={"Retry-After": str(wait)})


def by_student(user_id: uuid.UUID) -> None:
    _count(f"student:{user_id}", get_settings().requests_per_minute)


def by_address(request: Request) -> None:
    """For the routes that work without a session."""
    _count(f"address:{request.client.host if request.client else ''}", get_settings().sign_ins_per_minute)


def refresh_by_address(request: Request) -> None:
    """Keeps session renewal separate from sign-in attempts."""
    _count(f"refresh:{request.client.host if request.client else ''}", get_settings().sign_ins_per_minute)


class BodyLimit:
    """FastAPI reads the whole body before it asks who sent it, so anybody could fill the disk or the memory."""

    JSON = 2 * 1024 * 1024
    FIELDS = 1024 * 1024  # what the fields around a file may add

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            headers = dict(scope["headers"])
            form = headers.get(b"content-type", b"").lower().startswith(b"multipart/form-data")
            limit = get_settings().max_upload_bytes if form else self.JSON
            max_bytes = limit + self.FIELDS
            refusal = f"That is over the {limit // 1024**2} MB limit."
            # The server holds a sender to the length it gives. Browsers always give one.
            if b"transfer-encoding" in headers:
                return await JSONResponse({"detail": "Content-Length is required."}, 411)(scope, receive, send)
            if int(headers.get(b"content-length", b"0")) > max_bytes:
                return await JSONResponse({"detail": refusal}, 413)(scope, receive, send)
            if b"content-length" not in headers:
                seen = 0
                started = False

                async def bounded_receive() -> Message:
                    nonlocal seen
                    message = await receive()
                    if message["type"] == "http.request":
                        seen += len(message.get("body", b""))
                        if seen > max_bytes:
                            raise HTTPException(413, refusal)
                    return message

                async def tracked_send(message: Message) -> None:
                    nonlocal started
                    if message["type"] == "http.response.start":
                        started = True
                    await send(message)

                try:
                    await self.app(scope, bounded_receive, tracked_send)
                except HTTPException as e:
                    if not started:
                        await JSONResponse({"detail": e.detail}, e.status_code)(scope, receive, send)
                return
        await self.app(scope, receive, send)


SignIn = Depends(by_address)
Refresh = Depends(refresh_by_address)
