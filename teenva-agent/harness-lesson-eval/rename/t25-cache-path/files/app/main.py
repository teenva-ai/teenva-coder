from pathlib import Path

from app.cache import Cache
from app.diagnostics import diagnostics
from app.loader import load_settings

DEPLOY = Path(__file__).resolve().parent.parent / 'deploy'


def start(stage):
    settings = load_settings(DEPLOY, stage)
    return {'cache': Cache(settings), 'info': diagnostics(settings), 'settings': settings}
