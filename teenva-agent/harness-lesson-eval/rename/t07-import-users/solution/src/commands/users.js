export function importUsers(context, [source = 'ldap']) {
	const added = context.directory[source].filter(name => !context.users.includes(name));
	context.users.push(...added);
	return `${added.length} users added`;
}

export function listUsers(context) {
	return [...context.users].sort().join(', ');
}
