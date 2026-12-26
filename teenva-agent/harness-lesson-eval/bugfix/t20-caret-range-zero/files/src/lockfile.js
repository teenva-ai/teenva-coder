import { resolve } from './resolve.js';

/** Picks a version for every dependency. `registry` maps package names to their versions. */
export function createLock(dependencies, registry) {
	const lock = {};
	for (const [name, range] of Object.entries(dependencies)) {
		const version = resolve(range, registry[name] ?? []);
		if (!version) {
			throw new Error(`no version of ${name} for ${range}`);
		}
		lock[name] = version;
	}
	return lock;
}
