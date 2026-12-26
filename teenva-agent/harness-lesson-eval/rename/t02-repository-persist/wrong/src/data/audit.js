const WRITES = ['persist', 'saveAll'];

export function audited(repository, log) {
	for (const name of WRITES) {
		const original = repository[name];
		if (typeof original !== 'function') continue;
		repository[name] = function (...args) {
			log.push(name);
			return original.apply(this, args);
		};
	}
	return repository;
}
