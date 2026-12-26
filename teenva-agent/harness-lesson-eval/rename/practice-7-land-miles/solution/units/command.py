from units import convert

FUNCTIONS = {'miles': convert.to_land_miles, 'feet': convert.to_feet, 'yards': convert.to_yards}


def run(line):
    amount, _, unit = line.partition(' in ')
    function = FUNCTIONS.get(unit)
    if function is None:
        return f'unknown unit {unit}'
    return f'{function(float(amount))} {unit}'
