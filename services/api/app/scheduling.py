from datetime import UTC, datetime
from functools import lru_cache
from importlib.metadata import version
from typing import Any, cast

from fsrs import Card as FsrsCard
from fsrs import Rating, Scheduler

RECALL_TARGET = 0.9


def scheduler_version(target: float) -> str:
    return f"py-fsrs {version('fsrs')}, default weights, retention {target:.2f}"


@lru_cache
def _scheduler(target: float) -> Scheduler:
    """The target only moves the due date, not what is known about the memory, so old reviews can be replayed.

    Fuzzing is off so replaying the same review events always produces the same schedule.
    """
    return Scheduler(desired_retention=target, enable_fuzzing=False)


def new_state(now: datetime) -> dict[str, Any]:
    card = FsrsCard()
    card.due = now
    return dict(card.to_dict())


def review(
    state: dict[str, Any], rating: int, now: datetime, target: float = RECALL_TARGET
) -> tuple[dict[str, Any], datetime]:
    card, _ = _scheduler(target).review_card(FsrsCard.from_dict(cast(Any, state)), Rating(rating), now.astimezone(UTC))
    return dict(card.to_dict()), card.due


def preview(state: dict[str, Any], now: datetime, target: float = RECALL_TARGET) -> dict[int, int]:
    """Seconds until the next review for each possible rating."""
    return {r: round((review(state, r, now, target)[1] - now).total_seconds()) for r in (1, 2, 3, 4)}


def below_target(state: dict[str, Any], now: datetime, target: float) -> bool:
    card = FsrsCard.from_dict(cast(Any, state))
    return (
        card.last_review is not None
        and card.stability is not None
        and _scheduler(target).get_card_retrievability(card, now) < target
    )
