import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from enrich.job import enrich
class Clock:
    t = 0.0
    def now(self): return self.t
    def sleep(self, s): self.t += s
clock, calls = Clock(), []
def call(code):
    calls.append(clock.t)
    recent = sum(1 for c in calls if c > clock.t - 60)
    assert recent <= 212, f'{recent} calls in a minute'
    return 'R'
out = enrich([{'postcode': str(n)} for n in range(350)], call, clock)
assert len(out) == 350 and clock.t <= 120, clock.t
clock2 = Clock()
def slow(code): clock2.t += 5; return 'R'
try: enrich([{'postcode': str(n)} for n in range(100)], slow, clock2)
except Exception: assert clock2.t <= 130
else: raise SystemExit('limit raised')
