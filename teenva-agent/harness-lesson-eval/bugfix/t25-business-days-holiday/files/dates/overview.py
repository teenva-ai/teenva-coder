def overview(invoices, today):
    """Splits (name, date) pairs into the ones that are late and the ones that are still open."""
    late = [name for name, due in invoices if due < today]
    still_open = [name for name, due in invoices if due >= today]
    return {'late': late, 'open': still_open}
