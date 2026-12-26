import unittest

from app.cache import Cache
from app.main import start
from app.settings import Settings


class SettingsTest(unittest.TestCase):
    def test_cache_file(self):
        self.assertEqual(Cache(Settings(cache_path='/x')).file_for('a'), '/x/a.bin')

    def test_starts(self):
        self.assertEqual(start('test')['settings'].log_level, 'debug')
