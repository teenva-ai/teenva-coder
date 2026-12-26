from mailer.context import build_context
from mailer.labels import label
from mailer.letters import letter

ANN = {'name': 'Ann Lee', 'email': 'ann@example.com', 'city': 'Bonn'}
context = build_context(ANN, 'T')
assert context == {'client_name': 'Ann Lee', 'customer_email': 'ann@example.com', 'customer_city': 'Bonn', 'shop': 'T'}, context
assert letter('welcome', ANN) == {
    'to': 'ann@example.com',
    'subject': 'Welcome to Teashop, Ann Lee',
    'body': "Dear Ann,\nthis is Ann Lee's new account at Teashop.",
}, letter('welcome', ANN)
assert letter('moved', ANN) == {
    'to': 'ann@example.com', 'subject': 'We are coming to Bonn', 'body': 'Dear Ann,\nour next shop opens in Bonn.'}
assert label(ANN) == 'Ann Lee\nBonn', label(ANN)
from mailer.export import export

assert export([ANN]) == 'Name;Town\nAnn Lee;Bonn', export([ANN])
assert letter('reminder', ANN)['body'] == 'Dear Ann,\nyour order is still open. If you are not Ann Lee, please ignore this letter.'
