export class ApiClient {
	constructor(transport) {
		this.transport = transport;
	}

	fetchUser(id) {
		return this.transport(`/users/${id}`);
	}

	fetchTeam(id) {
		return this.transport(`/teams/${id}`);
	}

	fetchInvoices(teamId) {
		return this.transport(`/teams/${teamId}/invoices`);
	}

	updateUser(id, changes) {
		return this.transport(`/users/${id}`, changes);
	}
}
