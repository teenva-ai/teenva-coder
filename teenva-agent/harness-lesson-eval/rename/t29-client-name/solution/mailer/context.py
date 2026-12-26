def build_context(customer, shop):
    return {
        'client_name': customer['name'],
        'customer_email': customer['email'],
        'customer_city': customer['city'],
        'shop': shop,
    }
