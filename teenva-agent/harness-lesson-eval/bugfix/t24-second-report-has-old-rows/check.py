from reports.sales import SalesReport


def body(report):
    return [' '.join(line.split()) for line in report.render().splitlines()[2:]]


march = SalesReport('March')
march.add('Ann', 100)
april = SalesReport('April')
april.add('Bob', 40)
assert body(april) == ['Bob 40', 'Total: 40'], body(april)
assert body(march) == ['Ann 100', 'Total: 100'], body(march)
assert april.best_seller() == 'Bob'
may = SalesReport('May')
assert body(may) == ['Total: 0'], body(may)
june = SalesReport('June', [('Cy', 5), ('Cy', 6)])
june.add('Di', 1)
assert body(june) == ['Cy 5', 'Cy 6', 'Di 1', 'Total: 12'], body(june)
assert body(SalesReport('July')) == ['Total: 0']
