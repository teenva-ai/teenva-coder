from configparser import ConfigParser
from pathlib import Path

from worker.runner import run_chain


def run_scheduled(name, month):
    config = ConfigParser()
    config.read(Path(__file__).with_name('schedule.ini'))
    return run_chain(config[name]['chain'], {}, month)
