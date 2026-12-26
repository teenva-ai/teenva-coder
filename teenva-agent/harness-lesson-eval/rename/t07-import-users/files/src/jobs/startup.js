import * as commands from '../commands/index.js';

export function startup(context) {
	return [commands.syncUsers(context, ['ldap']), commands.syncGroups(context)];
}
