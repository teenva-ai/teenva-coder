const RENAMED = { 'sync-users': 'importUsers' };

export function handlerName(command) {
	return RENAMED[command] ?? command.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}
