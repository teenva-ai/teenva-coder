from units.convert import to_miles


def summary(name, meters):
    return f'{name}: {to_miles(meters)} mi'
