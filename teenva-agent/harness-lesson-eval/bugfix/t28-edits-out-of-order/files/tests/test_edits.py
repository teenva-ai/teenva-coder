import unittest

from edits.apply import apply_edits
from edits.check import find_overlap
from edits.edit import Edit
from edits.imports import import_edits
from edits.preview import preview
from edits.rename import rename_edits


class EditsTest(unittest.TestCase):
    def test_rename(self):
        source = 'a = 1\nb = a + a1\n'
        self.assertEqual(apply_edits(source, rename_edits(source, 'a', 'count')), 'count = 1\nb = count + a1\n')

    def test_delete(self):
        self.assertEqual(apply_edits('one two', [Edit(3, 7, '')]), 'one')
        self.assertEqual(apply_edits('one two', []), 'one two')

    def test_imports(self):
        source = '#!/usr/bin/env python3\nprint(1)\n'
        self.assertEqual(
            apply_edits(source, import_edits(source, ['os', 'sys'])),
            '#!/usr/bin/env python3\nimport os\nimport sys\nprint(1)\n',
        )

    def test_preview(self):
        self.assertEqual(preview('let a = b;', [Edit(4, 5, 'x')]), ['4: let [-a-][+x+]'])

    def test_overlap(self):
        self.assertIsNone(find_overlap([Edit(0, 2, ''), Edit(2, 3, 'x')]))
        self.assertEqual(find_overlap([Edit(1, 3, ''), Edit(0, 2, '')]), (Edit(0, 2, ''), Edit(1, 3, '')))

    def test_invalid(self):
        with self.assertRaises(ValueError):
            Edit(5, 4, '')
