def check_name(value):
    return None if value.strip() else 'name is missing'


def check_address(value):
    return None if '@' in value else 'email is not valid'


def check_age(value):
    return None if value.isdigit() else 'age is not a number'
