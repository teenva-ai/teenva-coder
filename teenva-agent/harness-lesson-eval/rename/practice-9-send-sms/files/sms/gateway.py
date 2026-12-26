OUTBOX = []


def send_text(number, text):
    OUTBOX.append((number, text[:40]))
    return True
