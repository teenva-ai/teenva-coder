export function createPool({ size = 4, timeout = 30 } = {}) {
	return { size, idleAfter: timeout * 1000 };
}
