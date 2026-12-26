import unittest

from units.convert import to_feet, to_miles


class ConvertTest(unittest.TestCase):
    def test_converts(self):
        self.assertEqual(to_miles(1609.344), 1)
        self.assertEqual(to_feet(3.048), 10)
