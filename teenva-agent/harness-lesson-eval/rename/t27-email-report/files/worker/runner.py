from worker import tasks
from worker.limits import attempts_for
from worker.registry import TASKS

__all__ = ['run', 'run_chain', 'tasks']


def run(name, state, month):
    function = TASKS[name]
    for attempt in range(1, attempts_for(name) + 1):
        try:
            return function(state, month)
        except ConnectionError:
            if attempt == attempts_for(name):
                raise


def run_chain(chain, state, month):
    for name in chain.split('>'):
        state = run(name.strip(), state, month)
    return state
