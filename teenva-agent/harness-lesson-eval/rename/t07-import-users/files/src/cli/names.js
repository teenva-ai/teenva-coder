export function handlerName(command) {
	return command.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}
