import { avatarView } from './avatar.js';
import { profileView } from './profile.js';

export function headerView(client, id) {
	return `${avatarView(client, id)} ${profileView(client, id)}`;
}
