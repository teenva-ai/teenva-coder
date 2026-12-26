class Dispatcher:
    def __init__(self, log=None):
        self.subscribers = []
        self.log = log

    def add(self, subscriber):
        self.subscribers.append(subscriber)
        return subscriber

    def publish(self, event, **data):
        if self.log is not None:
            self.log.append(event, data)
        self.deliver(event, data)

    def deliver(self, event, data):
        for subscriber in self.subscribers:
            handler = getattr(subscriber, f'on_{event}', None)
            if handler:
                handler(**data)
