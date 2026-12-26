from dataclasses import dataclass


@dataclass(frozen=True)
class Rules:
    """`closed` holds ISO weekdays, from 1 for Monday to 7 for Sunday."""

    per_day: int
    maximum: int
    closed: frozenset = frozenset()


RULES = Rules(per_day=20, maximum=500, closed=frozenset({7}))
