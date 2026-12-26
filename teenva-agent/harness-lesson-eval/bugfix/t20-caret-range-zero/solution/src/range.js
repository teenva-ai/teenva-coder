import { compareVersions, parseVersion } from './version.js';

/**
 * Checks a version against a range:
 * - `1.2.3` accepts only that version.
 * - `~1.2.3` accepts later patches of 1.2.
 * - `^1.2.3` accepts later versions as long as the first number that is not zero stays the same.
 * - `*` accepts everything.
 */
export function satisfies(version, range) {
	if (range === '*') {
		return true;
	}
	const base = range.replace(/^[~^]/, '');
	if (base === range) {
		return compareVersions(version, base) === 0;
	}
	const [major, minor, patch] = parseVersion(version);
	const [baseMajor, baseMinor, basePatch] = parseVersion(base);
	if (compareVersions(version, base) < 0 || major !== baseMajor) {
		return false;
	}
	if (range.startsWith('^') && major > 0) {
		return true;
	}
	return minor === baseMinor && (range.startsWith('~') || minor > 0 || patch === basePatch);
}
