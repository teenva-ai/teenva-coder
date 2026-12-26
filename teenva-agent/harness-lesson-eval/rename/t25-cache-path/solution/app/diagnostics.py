SHOWN = {'Cache': 'cache_path', 'Entries': 'cache_size', 'Log': 'log_level'}


def diagnostics(settings):
    return [f'{title}: {getattr(settings, name, "-")}' for title, name in SHOWN.items()]
