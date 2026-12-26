from urllib.parse import urlencode

PER_PAGE = 50


def tickets_url(customer, page):
    query = {"customer": customer, "limit": PER_PAGE, "offset": (page - 1) * PER_PAGE}
    return "/api/tickets?" + urlencode(query)
