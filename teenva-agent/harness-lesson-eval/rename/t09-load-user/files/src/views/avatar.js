export function avatarView(client, id) {
	return `<img alt="${client.fetchUser(id).name}">`;
}
