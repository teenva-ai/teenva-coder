def place_order(session, basket):
    for item in list(basket.items):
        session.do('withdraw', item, 1)
        basket.remove(item)
    return len(session.steps)
