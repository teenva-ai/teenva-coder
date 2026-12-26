from ledger.book import Book
from ledger.summary import by_name

FIRST = '2025-03-02;Shop;-20\n2025-03-10;Rent;-500'
SECOND = '2025-03-10;Rent;-500\n2025-03-20;Phone;-30'

book = Book()
book.import_statement(FIRST)
book.import_statement(SECOND)
assert [payment.name for payment in book.payments] == ['Shop', 'Rent', 'Phone'], book.payments
assert book.balance == -550, book.balance
book.import_statement(SECOND)
assert len(book.payments) == 3 and book.balance == -550

book = Book(opening=100)
bus = '2025-03-05;Bus;-3\n2025-03-05;Bus;-3\n2025-03-06;Bus;-3'
book.import_statement(bus)
assert len(book.payments) == 3 and book.balance == 91, (book.payments, book.balance)
book.import_statement(bus + '\n2025-03-07;Bus;-3\n2025-03-07;Bus;-3')
assert len(book.payments) == 5 and book.balance == 85, (book.payments, book.balance)
assert by_name(book) == {'Bus': -15}
