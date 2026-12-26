export function invite({ users, mailer }, name) {
	users.add({ name });
	mailer?.send(name, 'Welcome');
	return users.find(name).name;
}
