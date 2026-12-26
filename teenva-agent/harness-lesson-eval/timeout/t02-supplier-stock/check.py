import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from importer.locks import TableLocks
from importer.nightly import run, SETTINGS

class Store:
    def __init__(self): self.rows, self.etags = {}, {'halden': 'same', 'osei-tools': 'same'}
    def upsert(self, s, rows): self.rows.setdefault(s, []).extend(rows)
    def flush(self): pass
    def forget(self, s): pass
    def last_etag(self, s): return self.etags.get(s)
    def save_etag(self, s, e): self.etags[s] = e
class Feeds:
    def fetch(self, s): return {'etag': 'same' if s in ('halden', 'osei-tools') else 'new', 'rows': [{'sku': n} for n in range(70)]}
store = Store()
slept = []
written = run(Feeds(), store, TableLocks(sleep=slept.append))
assert written == {'northwind': 70, 'halden': 0, 'brightparts': 70, 'osei-tools': 0}, written
assert len(store.rows['brightparts']) == 70 and 'halden' not in store.rows
assert sum(slept) < 20 and SETTINGS['lock_wait_s'] <= 20
