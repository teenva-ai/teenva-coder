def clean_value(raw):
    """The value of a setting without quotes and without a comment behind it."""
    value = raw.strip()
    if value and value[0] in '\'"':
        end = value.find(value[0], 1)
        if end != -1:
            return value[1:end]
    return value.split('#')[0].strip()
