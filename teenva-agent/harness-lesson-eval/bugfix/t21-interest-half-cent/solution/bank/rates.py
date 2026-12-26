from decimal import Decimal


def parse_rate(text):
    """Turn '2.5%' or '0.025' into a fraction."""
    text = text.strip()
    if text.endswith('%'):
        return Decimal(text[:-1]) / 100
    return Decimal(text)


def rate_for(balance, tiers):
    """The rate text of the highest tier that the balance reaches. Tiers are (minimum, rate) pairs."""
    reached = [(minimum, rate) for minimum, rate in tiers if balance >= minimum]
    return max(reached)[1] if reached else '0%'
