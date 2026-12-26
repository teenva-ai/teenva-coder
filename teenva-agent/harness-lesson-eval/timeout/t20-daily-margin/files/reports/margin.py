import time

from reports.sensor import wait_for_inputs


def run(now, catalog, sleep=time.sleep):
    """now is the local start time of the job. Returns the margin in EUR cents per product."""
    rates_part, sales_part = wait_for_inputs(now.date(), catalog, sleep)
    rates = {row["currency"]: row["rate"] for row in catalog.read(rates_part)}
    margin = {}
    for sale in catalog.read(sales_part):
        cents = (sale["price"] - sale["cost"]) * rates[sale["currency"]]
        margin[sale["product"]] = margin.get(sale["product"], 0) + round(cents)
    return margin
