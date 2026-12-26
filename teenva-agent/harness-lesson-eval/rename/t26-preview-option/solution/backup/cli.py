import argparse

from backup.plan import build_plan


def parser():
    result = argparse.ArgumentParser(prog='backup', allow_abbrev=False)
    result.add_argument('source')
    result.add_argument('--target', default='/backup')
    result.add_argument('--preview', dest='simulate', action='store_true', help='only show what would be copied')
    result.add_argument('--keep', type=int, default=7)
    return result


def main(argv):
    return build_plan(parser().parse_args(argv))
