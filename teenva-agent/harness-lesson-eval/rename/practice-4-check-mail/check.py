from forms import checks
from forms.newsletter import subscribe
from forms.signup import sign_up
from forms.validate import validate
from importer.people import import_people

assert checks.check_address('a@b.de') is None and checks.check_address('a')
assert not hasattr(checks, 'check_email')
assert validate({'name': '', 'email': 'x', 'age': 'y', 'note': ''}) == ['name is missing', 'email is not valid', 'age is not a number']
users = []
assert sign_up(users, {'name': 'Ann', 'email': 'nope'}) == ['email is not valid'] and users == []
assert sign_up(users, {'name': 'Ann', 'email': 'a@b.de'}) == [] and users == ['a@b.de']
assert subscribe([], 'x') is False and subscribe([], 'x@y') is True
assert import_people(['Ann,a@b.de', 'Bo,x']) == [{'name': 'Ann', 'email': 'a@b.de'}]
