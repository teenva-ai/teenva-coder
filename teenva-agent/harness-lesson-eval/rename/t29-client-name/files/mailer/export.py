import json
from pathlib import Path

from mailer.context import build_context


def export(customers):
    columns = json.loads(Path(__file__).with_name('export.json').read_text())
    lines = [';'.join(column['title'] for column in columns)]
    for customer in customers:
        context = build_context(customer, '')
        lines.append(';'.join(context.get(column['field'], '') for column in columns))
    return '\n'.join(lines)
