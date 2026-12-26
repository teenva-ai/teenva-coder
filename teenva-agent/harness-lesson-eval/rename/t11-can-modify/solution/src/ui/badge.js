import { CAN_MODIFY as EDITOR } from '../auth/permissions.js';

export function badge(user) {
	return user.permissions.includes(EDITOR) ? 'Editor' : 'Reader';
}
