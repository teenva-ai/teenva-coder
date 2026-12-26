from configparser import ConfigParser
from importlib import import_module
from pathlib import Path


def _resolve(target):
    module, name = target.split(':')
    return getattr(import_module(module), name)


def run(job, text):
    config = ConfigParser()
    config.read(Path(__file__).with_name('jobs.ini'))
    return _resolve(config[job]['output'])(_resolve(config[job]['input'])(text))
