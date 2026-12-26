import doctest
from pathlib import Path

USAGE = Path(__file__).resolve().parent.parent / 'docs' / 'usage.txt'


def broken_examples():
    return doctest.testfile(str(USAGE), module_relative=False).failed
