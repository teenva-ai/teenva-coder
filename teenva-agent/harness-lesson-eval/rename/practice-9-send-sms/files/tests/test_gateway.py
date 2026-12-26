import unittest
from unittest import mock

from sms.gateway import send_text


class GatewayTest(unittest.TestCase):
    def test_cuts_long_texts(self):
        with mock.patch('sms.gateway.OUTBOX', []) as outbox:
            send_text('1', 'x' * 50)
            self.assertEqual(len(outbox[0][1]), 40)
