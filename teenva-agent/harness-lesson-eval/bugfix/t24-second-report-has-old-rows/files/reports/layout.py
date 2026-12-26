def underline(title):
    return [title, '-' * len(title)]


def row(label, value, width=12):
    return f'{label:<{width}}{value:>8}'
