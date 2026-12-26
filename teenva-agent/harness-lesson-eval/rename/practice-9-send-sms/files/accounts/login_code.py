from sms import send_text as deliver


def send_code(user, code):
    return deliver(user['phone'], f'Your code is {code}')
