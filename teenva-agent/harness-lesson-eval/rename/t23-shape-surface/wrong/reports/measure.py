MEASURES = {'name': 'name', 'surface': 'surface'}


def measure(shape):
    row = {}
    for key, member in MEASURES.items():
        value = getattr(shape, member, None)
        row[key] = value() if callable(value) else value
    return row
