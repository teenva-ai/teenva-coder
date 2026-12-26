from importlib import import_module

_LAZY = {
    'read_table': 'csvio',
    'load_header': 'csvio',
    'to_text': 'render',
}

__all__ = sorted(_LAZY)


def __getattr__(name):
    if name in _LAZY:
        return getattr(import_module(f'tabular.{_LAZY[name]}'), name)
    raise AttributeError(name)
