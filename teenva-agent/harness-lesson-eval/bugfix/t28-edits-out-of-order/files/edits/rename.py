import re

from edits.edit import Edit


def rename_edits(source, old, new):
    """Edits that rename a whole word everywhere."""
    return [Edit(match.start(), match.end(), new) for match in re.finditer(rf'\b{re.escape(old)}\b', source)]
