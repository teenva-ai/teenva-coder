import * as commands from '../commands/index.js';

export function startup(context) {
	return [commands.importUsers(context, ['ldap']), commands.syncGroups(context)];
}
