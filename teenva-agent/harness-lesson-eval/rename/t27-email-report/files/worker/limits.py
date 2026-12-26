ATTEMPTS = {'build_report': 1, 'send_report': 5}


def attempts_for(task_name):
    return ATTEMPTS.get(task_name, 2)
