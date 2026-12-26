import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
import settings
from addresscheck.pipeline import check_file
assert settings.LIMIT_S <= 30
rows = [{'street': str(n), 'country': 'BR' if n in (3, 17) else 'NO'} for n in range(40)]
accepted, rejected = check_file(rows, lambda s, c: (1, 2), limit_s=1)
assert len(accepted) == 38 and len(rejected) == 2, (len(accepted), len(rejected))
