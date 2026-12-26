import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from gallery import config
from gallery.cache import ThumbCache
from gallery.page import load_page
from gallery.renderer import Renderer
assert config.RENDER_LIMIT_S <= 6
calls = []
def scale(name, width):
    calls.append(name); return f'{name}@{width}'
r = Renderer(scale, ThumbCache())
assert load_page(['a', 'b'], r, limit_s=1) == ['a@320', 'b@320']
assert load_page(['c', 'a', 'd', 'b'], r, limit_s=1) == ['c@320', 'a@320', 'd@320', 'b@320']
assert sorted(calls) == ['a', 'b', 'c', 'd'], 'cache is no longer used'
