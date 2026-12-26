from pathlib import Path


def queue_for(task_name):
    for line in Path(__file__).with_name('queues.yml').read_text().splitlines():
        name, queue = line.split(': ')
        if name == task_name:
            return queue
    return 'default'
