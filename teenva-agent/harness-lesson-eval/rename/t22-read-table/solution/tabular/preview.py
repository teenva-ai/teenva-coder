from tabular import csvio

SECTIONS = {'header': 'load_header', 'rows': 'read_table'}


def preview(text, sections=SECTIONS):
    result = {}
    for section in sections:
        loader = getattr(csvio, SECTIONS[section], None)
        if loader is not None:
            result[section] = loader(text)
    return result
