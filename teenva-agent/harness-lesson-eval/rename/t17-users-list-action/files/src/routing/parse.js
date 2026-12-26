export function parseRoutes(text) {
	return text.trim().split('\n').map(line => {
		const [, path, target] = line.split(' ');
		const [controller, action] = target.split('#');
		return { path, controller, action };
	});
}
