from bank.money import round_money
from bank.rates import parse_rate, rate_for


def yearly_interest(balance, rate):
    """Interest in whole cents for one year on a Decimal balance."""
    return round_money(float(balance) * parse_rate(rate))


def grow(balance, rate, years):
    """The balance after some years when the interest is added once a year."""
    for _ in range(years):
        balance += yearly_interest(balance, rate)
    return balance


def tiered_interest(balance, tiers):
    return yearly_interest(balance, rate_for(balance, tiers))
