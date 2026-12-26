import unittest

from envfile.loader import load_env
from envfile.typed import get_bool, get_int, require


class LoaderTest(unittest.TestCase):
    def test_plain(self):
        self.assertEqual(load_env('# app\nexport A=1\n\nB = two # note\n'), {'A': '1', 'B': 'two'})

    def test_references(self):
        settings = load_env('HOST=db\nURL="${HOST}:$PORT/x"\n', {'PORT': '5432'})
        self.assertEqual(settings, {'HOST': 'db', 'URL': 'db:5432/x'})

    def test_double_quotes(self):
        self.assertEqual(load_env('A="x # y" # note'), {'A': 'x # y'})

    def test_single_quotes(self):
        self.assertEqual(load_env("HOME_DIR='$HOME/#1'", {'HOME': '/root'}), {'HOME_DIR': '$HOME/#1'})

    def test_typed(self):
        settings = load_env('DEBUG=yes\nPORT=80\nEMPTY=\n')
        self.assertTrue(get_bool(settings, 'DEBUG'))
        self.assertEqual(get_int(settings, 'PORT'), 80)
        with self.assertRaises(KeyError):
            require(settings, 'PORT', 'EMPTY')

    def test_broken_line(self):
        with self.assertRaises(ValueError):
            load_env('oops')
