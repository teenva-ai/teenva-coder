import unittest

from events.dispatcher import Dispatcher
from events.log import EventLog
from subscribers.directory import Directory
from users.service import UserService


class UsersTest(unittest.TestCase):
    def test_registers_a_user(self):
        log = EventLog()
        dispatcher = Dispatcher(log)
        directory = dispatcher.add(Directory())
        UserService(dispatcher).register('ann')
        self.assertEqual(directory.names, {'ann'})
        self.assertEqual([event for event, _ in log.entries()], ['user_registered'])
