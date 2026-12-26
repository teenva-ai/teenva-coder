def replay(log, dispatcher):
    count = 0
    for event, data in log.entries():
        dispatcher.deliver(event, data)
        count += 1
    return count
