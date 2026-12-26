import { ROLES } from '../auth/roles.js';

export function toRecord(name, role) {
	return { name, permissions: ROLES[role].join(',') };
}

export function fromRecord(record) {
	return { name: record.name, permissions: record.permissions.split(',') };
}
