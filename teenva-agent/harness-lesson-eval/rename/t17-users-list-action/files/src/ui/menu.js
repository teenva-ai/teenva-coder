import { readFileSync } from 'node:fs';
import { parseRoutes } from '../routing/parse.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

export function menu() {
	const routes = parseRoutes(read('../../config/routes.txt'));
	return JSON.parse(read('./menu.json')).flatMap(({ title, target }) => {
		const route = routes.find(({ controller, action }) => `${controller}#${action}` === target);
		return route ? [`${title}: ${route.path}`] : [];
	});
}
