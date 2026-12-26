import unittest

from shop.basket import Basket


class BasketTest(unittest.TestCase):
    def test_takes_out(self):
        basket = Basket()
        basket.put('tea')
        basket.remove('tea')
        self.assertEqual(basket.items, [])
