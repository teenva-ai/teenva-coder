import unittest

from tabular.csvio import load_header, load_rows


class CsvTest(unittest.TestCase):
    def test_reads_rows(self):
        self.assertEqual(load_rows('a,b\n1,2\n'), [{'a': '1', 'b': '2'}])
        self.assertEqual(load_header('a,b\n1,2\n'), ['a', 'b'])
