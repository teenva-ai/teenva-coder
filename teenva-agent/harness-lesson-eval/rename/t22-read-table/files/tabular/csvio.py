import csv
import io


def load_header(text):
    return next(csv.reader(io.StringIO(text)))


def load_rows(text):
    return [dict(row) for row in csv.DictReader(io.StringIO(text))]
