def statement(db, customer):
    return [
        f"{invoice.number}: {len(invoice.children(db, 'InvoiceLine'))} lines"
        for invoice in customer.children(db, 'Invoice')
    ]
