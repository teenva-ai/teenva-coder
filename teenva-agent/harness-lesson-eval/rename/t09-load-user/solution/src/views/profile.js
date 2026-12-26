export function profileView(client, id) {
	const user = client.loadUser(id);
	const team = client.fetchTeam(user.team);
	return `${user.name} (${team.name})`;
}
