import { list as allUsers } from './users.js';

export function team() {
	return `Our team: ${allUsers()}`;
}
