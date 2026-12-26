from shop.basket import Basket
from shop.order import place_order
from shop.returns import write_off
from stock import Inventory, Session
from stock.history import history

inventory = Inventory()
assert not hasattr(inventory, 'remove')
seen = []
watcher = lambda item, count: seen.append(count)
inventory.watch(watcher)
session = Session(inventory)
session.do('add', 'tea', 5)
session.do('withdraw', 'tea', 2)
assert history(session) == ['+5 tea', '-2 tea'], history(session)
assert session.undo() and inventory.counts == {'tea': 5}
inventory.unwatch(watcher)
assert seen == [5, 3, 5]
basket = Basket()
basket.put('tea')
basket.put('tea')
basket.put('tea')
basket.remove('tea')
place_order(session, basket)
assert basket.items == [] and inventory.counts == {'tea': 3}
assert history(session) == ['+5 tea', '-1 tea', '-1 tea']
assert session.undo() and session.undo() and session.undo()
assert inventory.counts == {'tea': 0}
inventory.add('mug', 2)
assert write_off(inventory, ['mug']) == 1
