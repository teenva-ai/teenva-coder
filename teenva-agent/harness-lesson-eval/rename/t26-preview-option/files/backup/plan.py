from backup.report import headline
from backup.rsync import rsync_command


def build_plan(args):
    commands = [rsync_command(args.source, args.target, simulate=args.simulate)]
    if not args.simulate:
        commands.append(['prune', args.target, str(args.keep)])
    return {'headline': headline(vars(args)), 'commands': commands}
