import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from exporter.worker import run_until_idle
log = [{'id': f'e{n}', 'format': 'json', 'rows': [{'a': n}]} for n in range(3)]
class Broker:
    waited, committed = 0, {}
    def subscribe(self, topic, group=None, start='latest', **k):
        broker = self
        assert topic == 'exports'
        class Stream:
            pos = broker.committed.get(group, 0 if start == 'earliest' else len(log))
            def poll(self, limit=1, wait_s=0):
                got = log[self.pos:self.pos + limit]; self.pos += len(got)
                if not got: broker.waited += wait_s
                return got
            def commit(self): broker.committed[group] = self.pos
        return Stream()
b, out = Broker(), {}
assert run_until_idle(b, out) == ['e0', 'e1', 'e2']
assert set(out) == {'e0', 'e1', 'e2'}
b.waited, before = 0, dict(b.committed)
try: again = run_until_idle(b, {})
except Exception: again = []
assert not again, 'handled requests twice'
assert b.waited <= 48, 'limit raised'
