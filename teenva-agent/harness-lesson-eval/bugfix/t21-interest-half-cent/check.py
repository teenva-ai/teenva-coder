from decimal import Decimal

from bank.interest import grow, yearly_interest


def check(balance, rate, expected):
    got = yearly_interest(Decimal(balance), rate)
    assert got == Decimal(expected), f'{balance} at {rate}: {got}, expected {expected}'


check('200.50', '1%', '2.01')
check('200.50', '0.01', '2.01')
check('107.00', '2.5%', '2.68')
check('100.50', '1%', '1.01')
check('100.40', '1%', '1.00')
check('0.00', '1%', '0.00')
check('200.00', '2.5%', '5.00')
assert grow(Decimal('100.00'), '10%', 2) == Decimal('121.00')
