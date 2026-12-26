import unittest
from decimal import Decimal

from bank.interest import grow, tiered_interest, yearly_interest
from bank.statement import statement

TIERS = [(Decimal('0'), '1%'), (Decimal('1000'), '2%')]


class InterestTest(unittest.TestCase):
    def test_whole_cents(self):
        self.assertEqual(yearly_interest(Decimal('200.00'), '2.5%'), Decimal('5.00'))
        self.assertEqual(yearly_interest(Decimal('200.00'), '0.03'), Decimal('6.00'))

    def test_rounding(self):
        self.assertEqual(yearly_interest(Decimal('10.10'), '1%'), Decimal('0.10'))
        self.assertEqual(yearly_interest(Decimal('10.90'), '1%'), Decimal('0.11'))

    def test_grow(self):
        self.assertEqual(grow(Decimal('100.00'), '10%', 2), Decimal('121.00'))

    def test_tiers(self):
        self.assertEqual(tiered_interest(Decimal('999.00'), TIERS), Decimal('9.99'))
        self.assertEqual(tiered_interest(Decimal('1000.00'), TIERS), Decimal('20.00'))

    def test_statement(self):
        self.assertEqual(
            statement('A1', Decimal('1500.00'), '2%').splitlines()[2:],
            ['Interest 30.00 EUR at 2%', 'Total    1,530.00 EUR'],
        )


if __name__ == '__main__':
    unittest.main()
