from helpdesk.api import tickets_url

LIMIT_S = 90


class ImportTimeout(Exception):
    pass


def import_tickets(customer, get, save, clock):
    """get(path) returns {"tickets": [...], "more": bool}."""
    started = clock()
    page, seen = 1, set()
    while True:
        body = get(tickets_url(customer, page))
        for ticket in body["tickets"]:
            save(ticket)
            seen.add(ticket["id"])
        if not body["more"]:
            return len(seen)
        if clock() - started > LIMIT_S:
            raise ImportTimeout(f"ticket import for {customer} timed out")
        page += 1
