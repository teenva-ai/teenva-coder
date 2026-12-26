from shop import admin, models
from shop.billing import invoice_total
from shop.database import connect
from shop.statement import statement

assert not hasattr(models, 'Invoice') and hasattr(models, 'InvoiceLine')
db = connect()
db.execute("INSERT INTO customers VALUES (1, 'Ann'), (2, 'Bo')")
db.execute("INSERT INTO invoices VALUES (1, 1, 'A1'), (2, 1, 'A2'), (3, 2, 'B1')")
db.execute('INSERT INTO invoicelines VALUES (1, 1, 10), (2, 1, 5), (3, 2, 7)')
assert [bill.number for bill in models.Bill.find(db)] == ['A1', 'A2', 'B1']
assert invoice_total(db, 'A1') == 15
ann = models.Customer.find(db)[0]
assert statement(db, ann) == ['A1: 2 lines', 'A2: 1 lines']
assert list(admin.overview(db).values()) == [2, 3], admin.overview(db)
