import configparser
from pathlib import Path


def load(path=Path(__file__).parent.parent / "settlement.ini"):
    parser = configparser.ConfigParser()
    parser.read(path)
    drop = parser["drop"]
    return {
        "pattern": drop["pattern"],
        "marker": drop["marker"],
        "poll_s": drop.getint("poll_s"),
        "stable_polls": drop.getint("stable_polls"),
        "limit_s": drop.getint("limit_s"),
    }


def is_stable(sizes, polls):
    return len(sizes) >= polls and len(set(sizes[-polls:])) == 1
