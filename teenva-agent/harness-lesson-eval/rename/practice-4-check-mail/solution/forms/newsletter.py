from forms.checks import check_address as problem_with


def subscribe(readers, email):
    if problem_with(email):
        return False
    readers.append(email)
    return True
