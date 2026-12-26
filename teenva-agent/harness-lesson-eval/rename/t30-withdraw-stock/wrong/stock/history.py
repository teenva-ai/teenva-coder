SIGNS = {'add': '+', 'withdraw': '-'}


def history(session):
    return [f"{SIGNS.get(action, '?')}{amount} {item}" for action, item, amount in session.steps]
