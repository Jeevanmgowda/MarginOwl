"""How many requests are taken in a minute."""

import threading
import time
import uuid
from collections import Counter

from fastapi import Depends, HTTPException, Request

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


SignIn = Depends(by_address)
Refresh = Depends(refresh_by_address)
