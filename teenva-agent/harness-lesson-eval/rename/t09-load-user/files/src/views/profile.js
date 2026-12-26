export function profileView(client, id) {
	const user = client.fetchUser(id);
	const team = client.fetchTeam(user.team);
	return `${user.name} (${team.name})`;
}
