def rsync_command(source, target, simulate=False):
    command = ['rsync', '--archive', '--delete']
    if simulate:
        command.append('--dry-run')
    return [*command, source, target]
