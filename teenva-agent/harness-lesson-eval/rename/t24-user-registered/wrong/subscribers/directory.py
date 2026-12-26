class Directory:
    def __init__(self):
        self.names = set()

    def on_user_registered(self, name, plan):
        self.names.add(name)

    def on_user_removed(self, name):
        self.names.discard(name)
