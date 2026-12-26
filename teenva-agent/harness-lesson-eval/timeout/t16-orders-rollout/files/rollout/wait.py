import time

from rollout.plan import load_plan


class RolloutTimeout(Exception):
    pass


def switch_when_healthy(service, get, switch, sleep=time.sleep):
    """get(url) returns an HTTP status. switch(service) moves the traffic."""
    plan = load_plan(service)
    sleep(plan.grace_s)
    waited, streak = plan.grace_s, 0
    while streak < plan.successes:
        if waited >= plan.limit_s:
            raise RolloutTimeout(f"rollout of {service} timed out after {plan.limit_s}s")
        streak = streak + 1 if get(plan.base_url + plan.path) == 200 else 0
        sleep(plan.interval_s)
        waited += plan.interval_s
    switch(service)
    return waited
