from access.control import AccessControl
from access.directory import Directory


def build(groups, grants):
    """Create access control from plain data.

    `groups` maps a group to its members, where '@name' stands for another group.
    `grants` maps a resource to a list of groups.
    """
    directory = Directory()
    for group, members in groups.items():
        for member in members:
            if member.startswith('@'):
                directory.add_group(group, member[1:])
            else:
                directory.add_user(group, member)
    access = AccessControl(directory)
    for resource, names in grants.items():
        for name in names:
            access.grant(resource, name)
    return directory, access
