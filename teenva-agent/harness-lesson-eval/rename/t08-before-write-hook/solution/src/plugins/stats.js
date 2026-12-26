const COUNTED = { beforeWrite: 'saves', beforeRemove: 'removals' };

export function stats() {
	const counts = {};
	const plugin = { name: 'stats', counts };
	for (const [hook, label] of Object.entries(COUNTED)) {
		plugin[hook] = () => {
			counts[label] = (counts[label] ?? 0) + 1;
		};
	}
	return plugin;
}
