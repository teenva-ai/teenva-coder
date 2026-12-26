from backup.cli import main

OPTIONS = {'keep': '--keep', 'simulate': '--preview'}


def run_wizard(source, answers):
    argv = [source]
    for name, option in OPTIONS.items():
        answer = answers.get(name)
        if answer is True:
            argv.append(option)
        elif answer:
            argv += [option, str(answer)]
    return main(argv)
