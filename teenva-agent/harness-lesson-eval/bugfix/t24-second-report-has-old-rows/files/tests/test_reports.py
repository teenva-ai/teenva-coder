import unittest

from reports.layout import row
from reports.sales import SalesReport


class ReportsTest(unittest.TestCase):
    def test_render(self):
        report = SalesReport('March')
        report.add('Ann', 100)
        report.add('Bob', 30)
        report.add('Ann', 20)
        self.assertEqual(report.render().splitlines(), [
            'March',
            '-----',
            'Ann              100',
            'Bob               30',
            'Ann               20',
            'Total: 150',
        ])
        self.assertEqual(report.best_seller(), 'Ann')

    def test_row(self):
        self.assertEqual(row('x', 5, width=3), 'x         5')

    def test_long_names_are_kept(self):
        self.assertTrue(row('Maximiliana Smith', 5).startswith('Maximiliana Smith'))


if __name__ == '__main__':
    unittest.main()
