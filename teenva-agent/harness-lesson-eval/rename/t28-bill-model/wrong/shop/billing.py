from shop.models import Bill


def invoice_total(db, number):
    [invoice] = Bill.find(db, 'number = ?', (number,))
    return sum(line.amount for line in invoice.children(db, 'InvoiceLine'))
