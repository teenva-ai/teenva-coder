import shlex
from pathlib import Path

from backup.cli import main

JOBS = Path(__file__).with_name('jobs.txt')


def run_jobs(only=None):
    results = {}
    for line in JOBS.read_text().splitlines():
        name, _, command = line.partition(':')
        if only is None or name == only:
            results[name] = main(shlex.split(command))
    return results
