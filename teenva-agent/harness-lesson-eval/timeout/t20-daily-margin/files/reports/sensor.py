import json
from datetime import timedelta
from pathlib import Path

CONFIG = json.loads((Path(__file__).parent / "inputs.json").read_text())


class InputTimeout(Exception):
    pass


def partition(dataset, day):
    return f"{dataset}/dt={day.isoformat()}"


def wait_for_inputs(run_day, catalog, sleep, config=CONFIG):
    """Return the partition of every input, in order."""
    found, waited = [], 0
    for item in config["inputs"]:
        name = partition(item["dataset"], run_day - timedelta(days=item["days_back"]))
        while not catalog.exists(name):
            if waited >= config["limit_s"]:
                raise InputTimeout(f"margin report timed out after {config['limit_s']}s")
            sleep(config["poll_s"])
            waited += config["poll_s"]
        found.append(name)
    return found
