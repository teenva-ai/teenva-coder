from shop.models import Invoice


def invoice_total(db, number):
    [invoice] = Invoice.find(db, 'number = ?', (number,))
    return sum(line.amount for line in invoice.children(db, 'InvoiceLine'))
