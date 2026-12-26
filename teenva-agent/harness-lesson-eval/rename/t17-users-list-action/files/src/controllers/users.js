const users = [{ id: '1', name: 'Ann' }, { id: '2', name: 'Bo' }];

export function index() {
	return users.map(user => user.name).join(', ');
}

export function show({ id }) {
	return users.find(user => user.id === id)?.name ?? 'unknown user';
}
