export function openAmount(client, teamId) {
	return client.fetchInvoices(teamId).reduce((sum, invoice) => sum + invoice.open, 0);
}
