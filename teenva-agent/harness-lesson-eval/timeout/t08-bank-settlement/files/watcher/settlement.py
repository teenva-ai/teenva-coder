import csv
import time
from pathlib import Path

from watcher.dropbox import is_stable, load


class SettlementTimeout(Exception):
    pass


def wait_for_file(folder, date, sleep=time.sleep, config=None):
    config = config or load()
    target = Path(folder) / config["pattern"].format(date=date)
    marker = Path(folder) / config["marker"].format(date=date)
    sizes, waited = [], 0
    while waited < config["limit_s"]:
        if target.exists():
            sizes.append(target.stat().st_size)
            if marker.exists() and is_stable(sizes, config["stable_polls"]):
                return target
        sleep(config["poll_s"])
        waited += config["poll_s"]
    raise SettlementTimeout(f"settlement {date} timed out after {config['limit_s']}s")


def import_settlement(folder, date, sleep=time.sleep):
    with open(wait_for_file(folder, date, sleep), newline="") as handle:
        return [(row["ref"], int(row["cents"])) for row in csv.DictReader(handle)]
