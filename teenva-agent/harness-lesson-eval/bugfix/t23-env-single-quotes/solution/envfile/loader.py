from envfile.expand import expand
from envfile.values import clean_value


def load_env(text, base=None):
    """Read settings, one NAME=value per line.

    - Empty lines and lines that start with # are skipped, `export` in front of a name is allowed.
    - A # behind the value starts a comment.
    - Values can use earlier settings and those in `base` as $NAME or ${NAME}.
    - Everything between single quotes is taken as it is. Between double quotes only $ is special.
    """
    known = dict(base or {})
    settings = {}
    for number, line in enumerate(text.splitlines(), start=1):
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        name, equals, raw = line.removeprefix('export ').partition('=')
        if not equals:
            raise ValueError(f'line {number}: expected NAME=value')
        value = clean_value(raw)
        if not raw.strip().startswith("'"):
            value = expand(value, known)
        settings[name.strip()] = known[name.strip()] = value
    return settings
