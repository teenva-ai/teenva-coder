/** Lists settings as `a.b=value` lines, sorted by name. */
export function describe(config, prefix = '') {
	return Object.entries(config)
		.flatMap(([key, value]) => {
			const name = prefix + key;
			return value !== null && typeof value === 'object' && !Array.isArray(value)
				? describe(value, `${name}.`)
				: [`${name}=${value}`];
		})
		.sort();
}
