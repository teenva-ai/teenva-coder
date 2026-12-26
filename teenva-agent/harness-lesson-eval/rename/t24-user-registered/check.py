import json

from events.dispatcher import Dispatcher
from events.log import EventLog
from events.replay import replay
from subscribers.counter import Counter
from subscribers.directory import Directory
from subscribers.welcome import Welcome
from users.service import UserService


def setup(log=None):
    dispatcher = Dispatcher(log)
    return dispatcher, dispatcher.add(Directory()), dispatcher.add(Welcome()), dispatcher.add(Counter())


class Spy:
    seen = 0

    def on_user_registered(self, name, plan):
        self.seen += 1


log = EventLog()
dispatcher, directory, welcome, counter = setup(log)
spy = dispatcher.add(Spy())
service = UserService(dispatcher)
service.register('ann', 'pro')
service.register('bo')
service.remove('bo')
assert spy.seen == 2
assert [json.loads(line)['event'] for line in log.lines] == ['user_registered', 'user_registered', 'user_removed']
assert directory.names == {'ann'}
assert welcome.sent == ['Welcome ann (pro)', 'Welcome bo']
assert counter.active() == 1

OLD = ['{"event": "user_created", "data": {"name": "ann", "plan": "pro"}}',
       '{"event": "user_created", "data": {"name": "bo", "plan": "free"}}',
       '{"event": "user_removed", "data": {"name": "bo"}}']
for lines in (OLD, log.lines):
    dispatcher, directory, welcome, counter = setup()
    assert replay(EventLog(lines), dispatcher) == 3
    assert directory.names == {'ann'}, directory.names
    assert welcome.sent == ['Welcome ann (pro)', 'Welcome bo']
    assert counter.active() == 1
