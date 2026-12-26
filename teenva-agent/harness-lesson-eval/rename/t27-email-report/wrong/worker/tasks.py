from worker.registry import task
from worker.texts import text_for


@task
def build_report(state, month):
    state['report'] = f'Report {month}'
    return state


@task
def email_report(state, month):
    text = text_for('email_report', month=month)
    state.setdefault('outbox', []).append(f"{state['report']}: {text}")
    return state


@task
def send_report_reminder(state, month):
    state.setdefault('outbox', []).append(text_for('send_report_reminder', month=month))
    return state
