from forms import checks

CHECKS = {'name': checks.check_name, 'email': checks.check_address, 'age': checks.check_age}


def validate(form):
    errors = []
    for field, value in form.items():
        check = CHECKS.get(field)
        error = check(value) if check else None
        if error:
            errors.append(error)
    return errors
