from worker import tasks
from worker.registry import TASKS
from worker.runner import run
from worker.schedule import run_scheduled

assert not hasattr(tasks, 'send_report')
assert set(TASKS) == {'build_report', 'email_report', 'send_report_reminder'}
state = tasks.email_report({'report': 'R'}, 'May')
assert state['outbox'] == ['R: Here are your numbers for May.'], state
assert run_scheduled('monthly', 'June')['outbox'] == ['Report June: Here are your numbers for June.']
assert run_scheduled('midmonth', 'June')['outbox'] == ['Please read the numbers for June.']
calls = []


def flaky(state, month):
    calls.append(month)
    if len(calls) < 5:
        raise ConnectionError
    return state


TASKS['email_report'] = flaky
run('email_report', {}, 'May')
assert len(calls) == 5
import subprocess

from worker.queues import queue_for

assert queue_for('email_report') == 'mail' and queue_for('build_report') == 'slow'
result = subprocess.run(['sh', 'scripts/report_now.sh', 'July'], capture_output=True, text=True, timeout=4)
assert result.stdout.strip() == 'Report July: Here are your numbers for July.', result
