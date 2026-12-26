export function parseVersion(text) {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (!match) {
		throw new Error(`invalid version: ${text}`);
	}
	return match.slice(1).map(Number);
}

/** Negative when `a` is older than `b`, positive when it is newer, 0 when they are equal. */
export function compareVersions(a, b) {
	const left = parseVersion(a);
	const right = parseVersion(b);
	for (let i = 0; i < 3; i++) {
		if (left[i] !== right[i]) {
			return left[i] - right[i];
		}
	}
	return 0;
}
