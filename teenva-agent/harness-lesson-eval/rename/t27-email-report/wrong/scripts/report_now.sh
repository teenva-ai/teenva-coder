#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
PYTHONPATH=. python3 -B -c "
from worker.runner import run_chain
print(run_chain('build_report > email_report', {}, '$1')['outbox'][0])
"
