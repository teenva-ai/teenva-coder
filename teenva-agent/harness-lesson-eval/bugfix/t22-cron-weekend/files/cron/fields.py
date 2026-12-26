def parse_field(text, low, high):
    """Read one field such as '*', '5', '1-5', '1,3' or '*/15' and return the set of values."""
    values = set()
    for part in text.split(','):
        body, _, step = part.partition('/')
        if body == '*':
            first, last = low, high
        elif '-' in body:
            first, last = (int(value) for value in body.split('-'))
        else:
            first = last = int(body)
        if not low <= first <= last <= high:
            raise ValueError(f'{part} is not between {low} and {high}')
        values.update(range(first, last + 1, int(step or 1)))
    return values
