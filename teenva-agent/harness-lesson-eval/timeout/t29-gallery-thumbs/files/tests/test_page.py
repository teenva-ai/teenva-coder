import time
import unittest

from gallery.cache import ThumbCache
from gallery.page import load_page
from gallery.renderer import Renderer, ThumbTimeout


class PageTest(unittest.TestCase):
    def test_renders_in_order(self):
        renderer = Renderer(lambda name, width: f"{name}@{width}", ThumbCache())
        self.assertEqual(load_page(["a", "b"], renderer), ["a@320", "b@320"])

    def test_slow_image(self):
        renderer = Renderer(lambda name, width: time.sleep(0.2), ThumbCache())
        with self.assertRaises(ThumbTimeout):
            load_page(["a"], renderer, limit_s=0.02)
