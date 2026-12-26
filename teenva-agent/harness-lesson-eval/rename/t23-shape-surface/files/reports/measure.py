MEASURES = ('name', 'area')


def measure(shape):
    row = {}
    for key in MEASURES:
        value = getattr(shape, key, None)
        row[key] = value() if callable(value) else value
    return row
