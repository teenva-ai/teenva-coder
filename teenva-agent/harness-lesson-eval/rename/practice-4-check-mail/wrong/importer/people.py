from forms import checks

RULES = [('name', checks.check_name), ('email', checks.check_address)]


def import_people(lines):
    good = []
    for line in lines:
        person = dict(zip(('name', 'email'), line.split(',')))
        if not any(rule(person[field]) for field, rule in RULES):
            good.append(person)
    return good
