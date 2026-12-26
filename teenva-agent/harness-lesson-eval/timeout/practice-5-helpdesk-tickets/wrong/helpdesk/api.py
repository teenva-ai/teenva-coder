from urllib.parse import urlencode

PER_PAGE = 200


def tickets_url(customer, page):
    query = {"customer": customer, "limit": PER_PAGE, "page": page}
    return "/api/tickets?" + urlencode(query)
