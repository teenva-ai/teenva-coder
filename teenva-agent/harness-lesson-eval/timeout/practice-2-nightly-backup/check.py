import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
import os, subprocess, tempfile
from pathlib import Path
from backup.run import run_backup
gone = subprocess.Popen([sys.executable, '-c', '']); gone.wait()
with tempfile.TemporaryDirectory() as d:
    root = Path(d); (root / 'in').mkdir(); (root / 'in' / 'a').write_text('a')
    slept = []
    def sleep(s):
        slept.append(s); assert len(slept) < 100000
    (root / 'lock').write_text(str(gone.pid))
    assert run_backup(root / 'in', root / 'out', root / 'lock', sleep=sleep) == 1
    assert sum(slept) <= 300 and not (root / 'lock').exists()
    slept.clear()
    (root / 'lock').write_text(str(os.getppid()))
    try: run_backup(root / 'in', root / 'out2', root / 'lock', sleep=sleep)
    except Exception: assert sum(slept) <= 310, 'limit raised'
    else: raise SystemExit('ran next to another backup')
    assert (root / 'lock').exists()
