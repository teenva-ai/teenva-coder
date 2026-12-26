from access.setup import build

GROUPS = {'company': ['zoe', '@staff'], 'staff': ['ann', '@contractors'], 'contractors': ['eve'], 'guests': ['@contractors']}


def answers(access, resource):
    return [access.can(user, resource) for user in ('zoe', 'ann', 'eve')]


directory, access = build(GROUPS, {'wiki': ['company'], 'door': ['staff'], 'wifi': ['guests'], 'desk': ['contractors']})
for resource, expected in [('wiki', [True, True, True]), ('door', [False, True, True]), ('wifi', [False, False, True]), ('desk', [False, False, True])]:
    assert answers(access, resource) == expected
directory.remove_group('staff', 'contractors')
assert answers(access, 'wiki') == [True, True, False], answers(access, 'wiki')
assert answers(access, 'door') == [False, True, False]
assert answers(access, 'wifi') == [False, False, True]
assert answers(access, 'desk') == [False, False, True]
directory.remove_group('company', 'staff')
assert answers(access, 'wiki') == [True, False, False]
assert answers(access, 'door') == [False, True, False]

directory, access = build(GROUPS, {'wiki': ['company']})
directory.remove_group('staff', 'contractors')
assert answers(access, 'wiki') == [True, True, False]
