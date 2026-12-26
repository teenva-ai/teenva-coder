import unittest

from tabular.csvio import load_header, read_table


class CsvTest(unittest.TestCase):
    def test_reads_rows(self):
        self.assertEqual(read_table('a,b\n1,2\n'), [{'a': '1', 'b': '2'}])
        self.assertEqual(load_header('a,b\n1,2\n'), ['a', 'b'])
