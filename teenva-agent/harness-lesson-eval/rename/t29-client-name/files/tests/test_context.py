import unittest

from mailer.context import build_context

ANN = {'name': 'Ann Lee', 'email': 'ann@example.com', 'city': 'Bonn'}


class ContextTest(unittest.TestCase):
    def test_has_the_customer(self):
        context = build_context(ANN, 'Teashop')
        self.assertEqual(context['customer_name'], 'Ann Lee')
        self.assertEqual(context['customer_city'], 'Bonn')
