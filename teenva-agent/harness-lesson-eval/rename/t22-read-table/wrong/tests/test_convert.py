import unittest
from unittest import mock

from tabular.convert import csv_to_text


class ConvertTest(unittest.TestCase):
    def test_converts(self):
        with mock.patch('tabular.csvio.read_table', return_value=[{'x': 1}]):
            self.assertEqual(csv_to_text('ignored'), 'x=1')
