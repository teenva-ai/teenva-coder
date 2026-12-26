export function signUp(users, { id, email }) {
	if (users.load(id)) throw new Error('user exists');
	return users.save({ id, email, active: true });
}
