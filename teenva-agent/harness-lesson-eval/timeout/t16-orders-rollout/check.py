import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from rollout.wait import switch_when_healthy
def attempt(healthy_from):
    slept, switched = [], []
    def get(url, *a, **k):
        assert len(slept) < 5000
        if url != 'http://orders-green.internal:9000/healthz': return 404
        return 200 if sum(slept) >= healthy_from else 503
    try:
        switch_when_healthy('orders', get, lambda s: switched.append(sum(slept)), sleep=slept.append)
    except Exception: pass
    return switched, sum(slept)
switched, total = attempt(35)
assert switched and 35 <= switched[0] <= 95, (switched, total)
switched, total = attempt(10 ** 9)
assert not switched and total <= 95, 'switched while unhealthy or limit raised'
seen = []
switch_when_healthy('catalog', lambda url: 200 if url.endswith('9100/health') else 404, seen.append, sleep=lambda s: None)
assert seen == ['catalog']
