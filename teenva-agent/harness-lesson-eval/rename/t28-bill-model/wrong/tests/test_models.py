import unittest

from shop.models import Customer, Bill


class ModelTest(unittest.TestCase):
    def test_describes_the_customer_table(self):
        self.assertEqual(Customer.table(), 'customers')
        self.assertEqual(Customer.all_columns(), ['id', 'name'])

    def test_keeps_the_values(self):
        self.assertEqual(Bill(id=1, number='A1').number, 'A1')
