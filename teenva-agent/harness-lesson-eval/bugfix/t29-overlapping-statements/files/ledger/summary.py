from collections import defaultdict


def by_name(book):
    totals = defaultdict(int)
    for payment in book.payments:
        totals[payment.name] += payment.amount
    return dict(totals)


def by_month(book):
    totals = defaultdict(int)
    for payment in book.payments:
        totals[payment.day.strftime('%Y-%m')] += payment.amount
    return dict(totals)
