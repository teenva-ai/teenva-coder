import unittest

from forms.checks import check_age, check_address


class CheckTest(unittest.TestCase):
    def test_checks(self):
        self.assertIsNone(check_address('a@b.de'))
        self.assertEqual(check_address('a'), 'email is not valid')
        self.assertIsNone(check_age('5'))
