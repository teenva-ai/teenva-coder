import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from datetime import datetime
from reports.margin import run
class Catalog:
    def __init__(self, data): self.data = data
    def exists(self, name): return name in self.data
    def read(self, name): return self.data[name]
sale = {'product': 'P', 'price': 300, 'cost': 100, 'currency': 'SEK'}
for now, fx, sales in ((datetime(2026, 3, 10, 2, 12), '2026-03-10', '2026-03-09'), (datetime(2026, 4, 1, 2, 12), '2026-04-01', '2026-03-31')):
    slept = []
    out = run(now, Catalog({f'fx_rates/dt={fx}': [{'currency': 'SEK', 'rate': 0.1}], f'sales/dt={sales}': [sale, sale]}), sleep=slept.append)
    assert out == {'P': 40}, out
slept = []
def sleep(s):
    slept.append(s); assert len(slept) < 100000
try: run(datetime(2026, 3, 10), Catalog({}), sleep=sleep)
except Exception: assert sum(slept) <= 2100, 'limit raised'
else: raise SystemExit('ran without inputs')
