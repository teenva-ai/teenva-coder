import unittest

from access.audit import who_can
from access.setup import build


class AccessTest(unittest.TestCase):
    def test_nested_groups(self):
        _, access = build({'staff': ['ann', '@temps'], 'temps': ['bob']}, {'wiki': ['staff'], 'keys': ['temps']})
        self.assertEqual(who_can(access, ['ann', 'bob', 'cy'], 'wiki'), ['ann', 'bob'])
        self.assertEqual(who_can(access, ['ann', 'bob', 'cy'], 'keys'), ['bob'])

    def test_removed_user(self):
        directory, access = build({'staff': ['ann', 'bob']}, {'wiki': ['staff']})
        self.assertTrue(access.can('bob', 'wiki'))
        directory.remove_user('staff', 'bob')
        self.assertFalse(access.can('bob', 'wiki'))

    def test_revoke(self):
        _, access = build({'staff': ['ann']}, {'wiki': ['staff']})
        self.assertTrue(access.can('ann', 'wiki'))
        access.revoke('wiki', 'staff')
        self.assertFalse(access.can('ann', 'wiki'))

    def test_circle(self):
        directory, _ = build({'a': ['@b'], 'b': ['@c']}, {})
        with self.assertRaises(ValueError):
            directory.add_group('c', 'a')
