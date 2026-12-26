from forms.validate import validate


def sign_up(users, form):
    errors = validate(form)
    if not errors:
        users.append(form['email'])
    return errors
