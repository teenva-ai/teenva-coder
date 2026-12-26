from pathlib import Path

import sms


def cost_of(function):
    for line in Path(__file__).with_name('costs.yaml').read_text().splitlines():
        name, cents = line.split(': ')
        if name == function.__name__:
            return int(cents)
    return 0


def monthly_cost():
    return len(sms.OUTBOX) * cost_of(sms.send_text)
