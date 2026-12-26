const CACHEABLE = new Set(['fetchUser', 'fetchTeam', 'fetchInvoices']);

export function cached(client) {
	const results = new Map();
	return new Proxy(client, {
		get(target, name) {
			const member = target[name];
			if (typeof member !== 'function') return member;
			return (...args) => {
				if (!CACHEABLE.has(name)) {
					results.clear();
					return member.apply(target, args);
				}
				const key = `${name}:${JSON.stringify(args)}`;
				if (!results.has(key)) results.set(key, member.apply(target, args));
				return results.get(key);
			};
		},
	});
}
