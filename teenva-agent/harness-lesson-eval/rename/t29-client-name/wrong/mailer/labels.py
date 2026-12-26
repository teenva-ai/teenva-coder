from mailer.context import build_context

LINES = ('client_name', 'customer_city')


def label(customer):
    context = build_context(customer, '')
    return '\n'.join(context.get(line, '') for line in LINES).strip()
