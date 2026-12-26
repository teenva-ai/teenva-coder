DAY = 24 * 60


def to_minutes(clock):
    """Minutes since midnight for a time such as '06:30'."""
    hours, minutes = clock.split(':')
    value = int(hours) * 60 + int(minutes)
    if not 0 <= value < DAY:
        raise ValueError(f'invalid time: {clock}')
    return value
