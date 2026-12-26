class Welcome:
    def __init__(self):
        self.sent = []

    def on_user_registered(self, name, plan):
        self.sent.append(f'Welcome {name}' + (' (pro)' if plan == 'pro' else ''))
