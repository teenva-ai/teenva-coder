export function signUp(users, { id, email }) {
	if (users.load(id)) throw new Error('user exists');
	return users.persist({ id, email, active: true });
}
