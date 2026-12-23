from datetime import UTC, datetime
from importlib.metadata import version
from typing import Any, cast

from fsrs import Card as FsrsCard
from fsrs import Rating, Scheduler

SCHEDULER_VERSION = f"py-fsrs {version('fsrs')}, default weights, retention 0.90"
# Fuzzing is off so replaying the same review events always produces the same schedule.
scheduler = Scheduler(desired_retention=0.9, enable_fuzzing=False)


def new_state(now: datetime) -> dict[str, Any]:
    card = FsrsCard()
    card.due = now
    return dict(card.to_dict())


def review(state: dict[str, Any], rating: int, now: datetime) -> tuple[dict[str, Any], datetime]:
    card, _ = scheduler.review_card(FsrsCard.from_dict(cast(Any, state)), Rating(rating), now.astimezone(UTC))
    return dict(card.to_dict()), card.due


def preview(state: dict[str, Any], now: datetime) -> dict[int, int]:
    """Seconds until the next review for each possible rating."""
    return {r: round((review(state, r, now)[1] - now).total_seconds()) for r in (1, 2, 3, 4)}
