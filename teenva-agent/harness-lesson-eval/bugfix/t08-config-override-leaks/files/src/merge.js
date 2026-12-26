function isPlainObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Merges nested settings. Lists and single values from `source` win. */
export function merge(target, source) {
	for (const [key, value] of Object.entries(source)) {
		if (isPlainObject(value) && isPlainObject(target[key])) {
			merge(target[key], value);
		} else {
			target[key] = value;
		}
	}
	return target;
}
