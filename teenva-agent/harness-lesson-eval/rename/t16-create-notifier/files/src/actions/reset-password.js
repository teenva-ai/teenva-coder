export function resetPassword(services, name) {
	const { users, mailer: channel } = services;
	const user = users.find(name);
	if (!user) return false;
	channel?.send(user.phone ?? user.name, 'Your code is 1234');
	return true;
}
