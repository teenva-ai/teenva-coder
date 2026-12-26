import { CAN_EDIT as EDITOR } from '../auth/permissions.js';

export function badge(user) {
	return user.permissions.includes(EDITOR) ? 'Editor' : 'Reader';
}
