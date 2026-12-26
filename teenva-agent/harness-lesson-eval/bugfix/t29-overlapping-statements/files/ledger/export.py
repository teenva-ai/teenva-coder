def export(book):
    lines = [f'{payment.day.isoformat()};{payment.name};{payment.amount}' for payment in book.payments]
    return '\n'.join([*lines, f'balance;{book.balance}'])
