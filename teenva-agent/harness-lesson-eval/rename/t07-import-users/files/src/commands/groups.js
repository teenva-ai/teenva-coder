export function syncGroups(context) {
	context.groups = [...new Set(context.users.map(name => name[0]))];
	return `${context.groups.length} groups`;
}
