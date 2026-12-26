import tabular


def csv_to_text(text):
    return tabular.to_text(tabular.load_rows(text))
