OUTBOX = []


def send_sms(number, text):
    OUTBOX.append((number, text[:40]))
    return True
