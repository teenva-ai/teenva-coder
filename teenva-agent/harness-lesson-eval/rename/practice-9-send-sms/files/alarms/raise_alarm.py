from configparser import ConfigParser
from importlib import import_module
from pathlib import Path

from alarms.board import show


def raise_alarm(shift, target, text):
    config = ConfigParser()
    config.read(Path(__file__).with_name('channels.ini'))
    module, name = config['channels'][shift].split(':')
    channel = getattr(import_module(module), name, show)
    return channel(target, text)
