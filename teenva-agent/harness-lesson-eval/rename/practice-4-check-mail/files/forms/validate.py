from forms import checks


def validate(form):
    errors = []
    for field, value in form.items():
        check = getattr(checks, f'check_{field}', None)
        error = check(value) if check else None
        if error:
            errors.append(error)
    return errors
