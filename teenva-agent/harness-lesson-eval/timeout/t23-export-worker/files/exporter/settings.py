import tomllib
from pathlib import Path


def worker_settings():
    with open(Path(__file__).parent.parent / "exporter.toml", "rb") as handle:
        return tomllib.load(handle)["worker"]
