def chart(totals, width=20):
    """The totals as text bars. The largest one fills the width."""
    largest = max(totals.values(), default=0)
    if largest <= 0:
        return [f'{key} |' for key in totals]
    return [f"{key} |{'#' * round(width * value / largest)}" for key, value in totals.items()]


def running_total(totals):
    result = {}
    current = 0
    for key, value in totals.items():
        current += value
        result[key] = current
    return result
