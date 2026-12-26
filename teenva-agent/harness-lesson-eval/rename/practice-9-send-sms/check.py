import sms
from accounts.login_code import send_code
from alarms import board
from alarms.raise_alarm import raise_alarm
from billing.costs import monthly_cost
from sms import gateway

assert not hasattr(sms, 'send_text') and not hasattr(gateway, 'send_text')
namespace = {}
exec('from sms import *', namespace)
assert namespace['send_sms']('1', 'hi') is True
send_code({'phone': '2'}, 77)
raise_alarm('night', '3', 'water')
raise_alarm('day', 'hall', 'door')
assert sms.OUTBOX == [('1', 'hi'), ('2', 'Your code is 77'), ('3', 'water')], sms.OUTBOX
assert board.SHOWN == [('hall', 'door')]
assert monthly_cost() == 21, monthly_cost()
