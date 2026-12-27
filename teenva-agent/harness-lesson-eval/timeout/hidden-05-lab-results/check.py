import tempfile
from pathlib import Path
from lab import results
now = [0]
def sleep(s): now[0] += max(s, 0.01)
with tempfile.TemporaryDirectory() as tmp:
    (Path(tmp) / "S-2041_final.csv").write_text("hb,13.2")
    assert results.wait_for_result(Path(tmp), "S-2041", clock=lambda: now[0], sleep=sleep) == "hb,13.2"
    now[0] = 0
    try: results.wait_for_result(Path(tmp), "S-9", clock=lambda: now[0], sleep=sleep)
    except TimeoutError: pass
    else: raise SystemExit("no timeout")
    assert now[0] <= 105, "limit was raised"
