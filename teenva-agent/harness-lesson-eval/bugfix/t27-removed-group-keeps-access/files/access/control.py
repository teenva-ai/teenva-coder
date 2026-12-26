class AccessControl:
    """Decides who can open what. Answers are kept until something changes."""

    def __init__(self, directory):
        self._directory = directory
        self._grants = {}
        self._answers = {}
        directory.on_change(self._answers.clear)

    def grant(self, resource, group):
        self._grants.setdefault(resource, set()).add(group)
        self._answers.clear()

    def revoke(self, resource, group):
        self._grants.get(resource, set()).discard(group)
        self._answers.clear()

    def can(self, user, resource):
        key = (user, resource)
        if key not in self._answers:
            groups = self._grants.get(resource, ())
            self._answers[key] = any(user in self._directory.users_of(group) for group in groups)
        return self._answers[key]
