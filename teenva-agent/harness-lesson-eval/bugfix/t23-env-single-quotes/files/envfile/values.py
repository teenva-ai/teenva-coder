def clean_value(raw):
    """The value of a setting without quotes and without a comment behind it."""
    value = raw.split('#')[0].strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in '\'"':
        value = value[1:-1]
    return value
