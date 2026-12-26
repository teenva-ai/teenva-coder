export function createClock() {
	return { now: () => '2026-01-01' };
}

export function createNotifier({ clock }) {
	const sent = [];
	return {
		sent,
		send(to, text) {
			sent.push(`${clock.now()} ${to}: ${text}`);
		},
	};
}

export function createUsers() {
	const users = new Map([['ann', { name: 'ann', phone: '+49 1' }]]);
	return { find: name => users.get(name), add: user => users.set(user.name, user) };
}
