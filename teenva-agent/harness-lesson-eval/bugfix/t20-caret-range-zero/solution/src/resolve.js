import { satisfies } from './range.js';
import { compareVersions } from './version.js';

/** The newest version in the range, or undefined when there is none. */
export function resolve(range, versions) {
	return versions
		.filter(version => satisfies(version, range))
		.sort(compareVersions)
		.at(-1);
}
