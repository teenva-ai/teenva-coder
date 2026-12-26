import unittest

from forms.checks import check_age, check_email


class CheckTest(unittest.TestCase):
    def test_checks(self):
        self.assertIsNone(check_email('a@b.de'))
        self.assertEqual(check_email('a'), 'email is not valid')
        self.assertIsNone(check_age('5'))
