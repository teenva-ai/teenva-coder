PAIRS = [('add', 'remove'), ('watch', 'unwatch')]


def opposite(action):
    for first, second in PAIRS:
        if action == first:
            return second
        if action == second:
            return first
    return None
