const kebab = key => key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);

export function variables(theme) {
	return new Map(Object.entries(theme).map(([key, value]) => [`--${kebab(key)}`, value]));
}
