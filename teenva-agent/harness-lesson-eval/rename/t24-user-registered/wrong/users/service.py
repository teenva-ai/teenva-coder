class UserService:
    def __init__(self, dispatcher):
        self.dispatcher = dispatcher

    def register(self, name, plan='free'):
        self.dispatcher.publish('user_registered', name=name, plan=plan)

    def remove(self, name):
        self.dispatcher.publish('user_removed', name=name)
