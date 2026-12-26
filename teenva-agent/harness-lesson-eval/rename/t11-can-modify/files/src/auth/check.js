import * as permissions from './permissions.js';

export function isAllowed(user, name) {
	const permission = permissions[name];
	return permission !== undefined && user.permissions.includes(permission);
}
