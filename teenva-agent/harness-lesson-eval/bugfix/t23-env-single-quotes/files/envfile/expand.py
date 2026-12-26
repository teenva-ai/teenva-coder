import re

REFERENCE = re.compile(r'\$(\w+)|\$\{(\w+)\}')


def expand(value, known):
    """Replace $NAME and ${NAME}. Unknown names become empty."""
    return REFERENCE.sub(lambda match: known.get(match.group(1) or match.group(2), ''), value)
