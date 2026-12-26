def rsync_command(source, target, simulate=False):
    command = ['rsync', '--archive', '--delete']
    if simulate:
        command.append('--preview')
    return [*command, source, target]
