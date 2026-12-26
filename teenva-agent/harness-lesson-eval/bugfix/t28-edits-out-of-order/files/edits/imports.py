from edits.edit import Edit


def import_edits(source, modules):
    """Edits that add imports at the top, below a first line with #!."""
    position = source.index('\n') + 1 if source.startswith('#!') and '\n' in source else 0
    return [Edit(position, position, f'import {module}\n') for module in modules]
