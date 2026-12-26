from units import convert


def run(line):
    amount, _, unit = line.partition(' in ')
    function = getattr(convert, f'to_{unit}', None)
    if function is None:
        return f'unknown unit {unit}'
    return f'{function(float(amount))} {unit}'
