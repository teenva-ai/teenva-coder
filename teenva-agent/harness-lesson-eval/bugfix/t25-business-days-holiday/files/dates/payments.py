from dates.business import add_business_days
from dates.calendars import holidays_for


def payment_date(invoice_date, terms, country='none'):
    """The day on which the money has to arrive."""
    return add_business_days(invoice_date, terms, holidays_for(country))


def order_deadline(payment, processing_days, country='none'):
    """The last day to send the order to the bank so that it is paid in time."""
    return add_business_days(payment, -processing_days, holidays_for(country))
