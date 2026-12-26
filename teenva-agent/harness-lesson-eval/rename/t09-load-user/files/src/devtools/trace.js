const TRACED = { fetchUser: 'user', fetchTeam: 'team', fetchInvoices: 'invoices' };

export function trace(client, lines) {
	for (const [method, label] of Object.entries(TRACED)) {
		const original = client[method]?.bind(client);
		if (!original) continue;
		client[method] = id => {
			lines.push(`${label} ${id}`);
			return original(id);
		};
	}
	return client;
}
