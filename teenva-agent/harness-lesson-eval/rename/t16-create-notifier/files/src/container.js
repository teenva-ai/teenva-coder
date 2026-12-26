import { readFileSync } from 'node:fs';
import * as factories from './services/factories.js';

const registry = JSON.parse(readFileSync(new URL('./services/registry.json', import.meta.url), 'utf8'));

export function createContainer(overrides = {}) {
	const instances = new Map(Object.entries(overrides));
	const services = new Proxy({}, {
		get: (_, name) => resolve(name),
	});
	function resolve(name) {
		if (!instances.has(name)) {
			const factory = factories[registry[name]];
			instances.set(name, factory ? factory(services) : null);
		}
		return instances.get(name);
	}
	return { resolve, services };
}
