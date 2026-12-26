import unittest
from datetime import date

from ledger.book import Book
from ledger.export import export
from ledger.summary import by_month, by_name


class BookTest(unittest.TestCase):
    def test_import(self):
        book = Book(opening=1000)
        self.assertEqual(book.import_statement('2025-03-05;Shop;-20\n2025-03-01;Pay;300\n'), 2)
        self.assertEqual(export(book), '2025-03-01;Pay;300\n2025-03-05;Shop;-20\nbalance;1280')

    def test_same_payment_on_one_day(self):
        book = Book()
        self.assertEqual(book.import_statement('2025-03-05;Bus;-3\n2025-03-05;Bus;-3\n2025-03-06;Bus;-3'), 3)
        self.assertEqual(book.balance, -9)

    def test_months(self):
        book = Book()
        book.import_statement('2025-03-05;Shop;-20\n2025-03-30;Shop;-5')
        book.import_statement('2025-04-01;Shop;-7')
        self.assertEqual(by_month(book), {'2025-03': -25, '2025-04': -7})
        self.assertEqual(by_name(book), {'Shop': -32})

    def test_between(self):
        book = Book()
        book.import_statement('2025-03-05;Shop;-20\n2025-03-30;Shop;-5')
        self.assertEqual([p.amount for p in book.between(date(2025, 3, 5), date(2025, 3, 29))], [-20])
