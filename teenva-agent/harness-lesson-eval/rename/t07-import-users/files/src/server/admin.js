import { listUsers, syncUsers } from '../commands/users.js';

export function adminAction(context, action) {
	if (action === 'refresh') syncUsers(context, []);
	return listUsers(context);
}
