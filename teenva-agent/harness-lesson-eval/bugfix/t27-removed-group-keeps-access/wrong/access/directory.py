class Directory:
    """Groups of users. A group can contain other groups."""

    def __init__(self):
        self._users = {}
        self._groups = {}
        self._expanded = {}
        self._listeners = []

    def on_change(self, listener):
        self._listeners.append(listener)

    def add_user(self, group, user):
        self._users.setdefault(group, set()).add(user)
        self._changed(group)

    def remove_user(self, group, user):
        self._users.get(group, set()).discard(user)
        self._changed(group)

    def add_group(self, parent, child):
        if parent == child or parent in self._below(child):
            raise ValueError(f'{child} already contains {parent}')
        self._groups.setdefault(parent, set()).add(child)
        self._changed(parent)

    def remove_group(self, parent, child):
        self._groups.get(parent, set()).discard(child)
        self._changed(parent)

    def users_of(self, group):
        """Everybody in the group and in the groups below it."""
        if group not in self._expanded:
            users = set(self._users.get(group, ()))
            for child in self._groups.get(group, ()):
                users |= self.users_of(child)
            self._expanded[group] = users
        return self._expanded[group]

    def _below(self, group):
        found = set()
        for child in self._groups.get(group, ()):
            found |= {child} | self._below(child)
        return found

    def _changed(self, group):
        self._expanded.pop(group, None)
        for listener in self._listeners:
            listener()
