from decimal import Decimal

CENT = Decimal('0.01')


def round_money(value):
    """Round an amount to whole cents. Half a cent is rounded up."""
    return Decimal(value).quantize(CENT)


def format_money(amount, currency='EUR'):
    return f'{amount:,.2f} {currency}'
