TRUE_WORDS = {'1', 'true', 'yes', 'on'}


def get_bool(settings, name, default=False):
    value = settings.get(name)
    return default if value in (None, '') else value.lower() in TRUE_WORDS


def get_int(settings, name, default=0):
    value = settings.get(name)
    return default if value in (None, '') else int(value)


def require(settings, *names):
    missing = [name for name in names if not settings.get(name)]
    if missing:
        raise KeyError(f"missing settings: {', '.join(missing)}")
