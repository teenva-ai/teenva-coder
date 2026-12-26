def who_can(access, users, resource):
    return sorted(user for user in users if access.can(user, resource))
