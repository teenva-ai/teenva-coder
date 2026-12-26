import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Plan:
    base_url: str
    path: str
    interval_s: int
    successes: int
    grace_s: int
    limit_s: int


def load_plan(service):
    plans = json.loads((Path(__file__).parent.parent / "rollout.json").read_text())
    return Plan(**plans[service])
