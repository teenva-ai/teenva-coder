import unittest

from stock import Inventory


class InventoryTest(unittest.TestCase):
    def test_counts(self):
        inventory = Inventory()
        inventory.add('tea', 3)
        inventory.withdraw('tea', 1)
        self.assertEqual(inventory.counts, {'tea': 2})
        with self.assertRaises(ValueError):
            inventory.withdraw('tea', 5)
