import { listUsers, importUsers } from '../commands/users.js';

export function adminAction(context, action) {
	if (action === 'refresh') importUsers(context, []);
	return listUsers(context);
}
