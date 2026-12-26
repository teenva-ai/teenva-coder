from library.fines import fine_for


def reminder(title, due, today, rules):
    fine = fine_for(due, today, rules)
    if fine == 0:
        return f'Please return "{title}" by {due.isoformat()}.'
    return f'"{title}" was due on {due.isoformat()}. The fine is {fine / 100:.2f}.'
