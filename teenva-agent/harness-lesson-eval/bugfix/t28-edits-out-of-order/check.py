from edits.apply import apply_edits
from edits.edit import Edit
from edits.imports import import_edits
from edits.rename import rename_edits


def check(got, expected):
    assert got == expected, f'{got!r}, expected {expected!r}'


check(apply_edits('let a = b;', [Edit(8, 9, 'y'), Edit(4, 5, 'total')]), 'let total = y;')
check(apply_edits('let a = b;', [Edit(4, 5, 'total'), Edit(8, 9, 'y')]), 'let total = y;')
check(apply_edits('abcdef', [Edit(4, 5, ''), Edit(0, 1, 'XYZ'), Edit(2, 3, '--')]), 'XYZb--df')
check(apply_edits('ab', [Edit(1, 1, '1'), Edit(1, 1, '2'), Edit(0, 0, '0'), Edit(1, 1, '3')]), '0a123b')
source = 'x = os\n'
edits = [*rename_edits(source, 'x', 'path'), *import_edits('', [])]
check(apply_edits(source, edits), 'path = os\n')
source = 'print(name)\n'
check(apply_edits(source, [*rename_edits(source, 'name', 'os.name'), *import_edits(source, ['os', 'sys'])]), 'import os\nimport sys\nprint(os.name)\n')
given = [Edit(1, 2, 'x'), Edit(0, 1, 'y')]
check(apply_edits('ab', given), 'yx')
