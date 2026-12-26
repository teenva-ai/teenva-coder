export function avatarView(client, id) {
	return `<img alt="${client.loadUser(id).name}">`;
}
