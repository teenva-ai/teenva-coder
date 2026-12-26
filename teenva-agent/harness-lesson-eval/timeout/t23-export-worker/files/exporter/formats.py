import csv
import io
import json


def render(rows, kind):
    if kind == "json":
        return json.dumps(rows, sort_keys=True)
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=sorted(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue()
