import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
import tempfile
from pathlib import Path
from watcher.settlement import import_settlement
with tempfile.TemporaryDirectory() as d:
    slept = []
    (Path(d) / 'settlement_0412.csv').write_text('ref,cents\nA1,250\n')
    def sleep(s):
        slept.append(s)
        if sum(slept) >= 20: (Path(d) / 'settlement_0412.csv.ok').touch()
        assert len(slept) < 10000
    assert import_settlement(d, '0412', sleep) == [('A1', 250)]
    assert 20 <= sum(slept) <= 60, slept
with tempfile.TemporaryDirectory() as d:
    slept = []
    (Path(d) / 'settlement_0413.csv').write_text('ref,cents\nA1,250\n')
    try:
        import_settlement(d, '0413', slept.append)
    except Exception:
        assert sum(slept) <= 65, 'limit raised'
    else:
        raise SystemExit('imported an unfinished file')
