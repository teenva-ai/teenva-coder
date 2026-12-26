from sms import send_sms as deliver


def send_code(user, code):
    return deliver(user['phone'], f'Your code is {code}')
