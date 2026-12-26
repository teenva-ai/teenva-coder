import json

from app.envfile import read_env
from app.settings import Settings


def _convert(name, value):
    return int(value) if isinstance(getattr(Settings, name), int) else value


def load_settings(folder, stage):
    values = json.loads((folder / 'base.json').read_text())
    env = read_env(folder / f'{stage}.env')
    for name in Settings.names():
        variable = f'APP_{name.upper()}'
        if variable in env:
            values[name] = _convert(name, env[variable])
    return Settings(**values)
