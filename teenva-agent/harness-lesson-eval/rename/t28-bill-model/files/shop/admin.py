from shop import models

SECTIONS = {'Customers': 'Customer', 'Invoices': 'Invoice'}


def overview(db):
    result = {}
    for title, name in SECTIONS.items():
        model = getattr(models, name, None)
        if model:
            result[title] = len(model.find(db))
    return result
