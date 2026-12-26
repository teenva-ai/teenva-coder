from shop.orm import Model, Reference


class Customer(Model):
    columns = ('name',)


class Bill(Model):
    table_name = 'invoices'
    columns = ('number',)
    parent = Reference('Customer')


class InvoiceLine(Model):
    columns = ('amount',)
    parent = Reference('Bill', 'invoice_id')
