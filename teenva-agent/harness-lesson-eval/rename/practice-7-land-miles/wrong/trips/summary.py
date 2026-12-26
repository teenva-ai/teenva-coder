from units.convert import to_land_miles


def summary(name, meters):
    return f'{name}: {to_land_miles(meters)} mi'
