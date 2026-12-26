from shop.orm import Model, Reference


class Customer(Model):
    columns = ('name',)


class Invoice(Model):
    columns = ('number',)
    parent = Reference('Customer')


class InvoiceLine(Model):
    columns = ('amount',)
    parent = Reference('Invoice')
