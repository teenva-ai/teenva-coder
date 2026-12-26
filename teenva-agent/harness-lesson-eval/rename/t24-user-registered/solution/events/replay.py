RENAMED = {'user_created': 'user_registered'}


def replay(log, dispatcher):
    count = 0
    for event, data in log.entries():
        dispatcher.deliver(RENAMED.get(event, event), data)
        count += 1
    return count
