/**
 * Graph helpers over file-level import edges. Pure functions on plain arrays so they can be tested
 * without a database. An edge `from -> to` means `from` imports `to`.
 */

export interface Edge {
	from: string;
	to: string;
}

export interface Reached {
	path: string;
	distance: number;
}

function adjacency(edges: readonly Edge[], reverse: boolean): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const edge of edges) {
		if (!edge.from || !edge.to || edge.from === edge.to) {
			continue;
		}
		const [key, value] = reverse ? [edge.to, edge.from] : [edge.from, edge.to];
		const list = map.get(key);
		if (list) {
			list.push(value);
		} else {
			map.set(key, [value]);
		}
	}
	return map;
}

/** Files reachable from `start` in up to `depth` hops, nearest first. `reverse` walks importers instead of imports. */
export function reachable(edges: readonly Edge[], start: string, depth: number, reverse: boolean, limit = 500): { reached: Reached[]; truncated: boolean } {
	const next = adjacency(edges, reverse);
	const seen = new Set([start]);
	const reached: Reached[] = [];
	let frontier = [start];
	for (let distance = 1; distance <= depth && frontier.length > 0; distance++) {
		const following: string[] = [];
		for (const current of frontier) {
			for (const target of next.get(current) ?? []) {
				if (seen.has(target)) {
					continue;
				}
				seen.add(target);
				if (reached.length >= limit) {
					return { reached, truncated: true };
				}
				reached.push({ path: target, distance });
				following.push(target);
			}
		}
		frontier = following;
	}
	return { reached, truncated: false };
}

/** The shortest import chain from `from` to `to`, or undefined when `from` never reaches `to`. */
export function shortestPath(edges: readonly Edge[], from: string, to: string, maxDepth = 12): string[] | undefined {
	if (from === to) {
		return [from];
	}
	const next = adjacency(edges, false);
	const parent = new Map<string, string>();
	const seen = new Set([from]);
	let frontier = [from];
	for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
		const following: string[] = [];
		for (const current of frontier) {
			for (const target of next.get(current) ?? []) {
				if (seen.has(target)) {
					continue;
				}
				seen.add(target);
				parent.set(target, current);
				if (target === to) {
					const chain = [to];
					while (chain[0] !== from) {
						chain.unshift(parent.get(chain[0]) as string);
					}
					return chain;
				}
				following.push(target);
			}
		}
		frontier = following;
	}
	return undefined;
}

/** Strongly connected components with more than one file, so each is an import cycle. Iterative Tarjan. */
export function importCycles(edges: readonly Edge[], maxCycles = 10, maxFiles = 12): string[][] {
	const next = adjacency(edges, false);
	const nodes = new Set<string>();
	for (const edge of edges) {
		nodes.add(edge.from);
		nodes.add(edge.to);
	}
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const onStack = new Set<string>();
	const stack: string[] = [];
	const cycles: string[][] = [];
	let counter = 0;
	for (const root of [...nodes].sort()) {
		if (index.has(root)) {
			continue;
		}
		const work: Array<{ node: string; targets: string[]; at: number }> = [];
		const enter = (node: string) => {
			index.set(node, counter);
			low.set(node, counter);
			counter++;
			stack.push(node);
			onStack.add(node);
			work.push({ node, targets: next.get(node) ?? [], at: 0 });
		};
		enter(root);
		while (work.length > 0) {
			const frame = work[work.length - 1];
			if (frame.at < frame.targets.length) {
				const target = frame.targets[frame.at++];
				if (!index.has(target)) {
					enter(target);
				} else if (onStack.has(target)) {
					low.set(frame.node, Math.min(low.get(frame.node) as number, index.get(target) as number));
				}
				continue;
			}
			work.pop();
			if (work.length > 0) {
				const parentFrame = work[work.length - 1];
				low.set(parentFrame.node, Math.min(low.get(parentFrame.node) as number, low.get(frame.node) as number));
			}
			if (low.get(frame.node) === index.get(frame.node)) {
				const component: string[] = [];
				let member: string | undefined;
				do {
					member = stack.pop();
					if (member === undefined) {
						break;
					}
					onStack.delete(member);
					component.push(member);
				} while (member !== frame.node);
				if (component.length > 1) {
					cycles.push(component.sort().slice(0, maxFiles));
				}
			}
		}
	}
	return cycles.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0])).slice(0, maxCycles);
}

/** Files ranked by how many other files import them. */
export function hubFiles(edges: readonly Edge[], limit = 15): Array<{ path: string; importers: number }> {
	const importers = new Map<string, Set<string>>();
	for (const edge of edges) {
		if (!edge.from || !edge.to || edge.from === edge.to) {
			continue;
		}
		const set = importers.get(edge.to) ?? new Set<string>();
		set.add(edge.from);
		importers.set(edge.to, set);
	}
	return [...importers.entries()]
		.map(([filePath, set]) => ({ path: filePath, importers: set.size }))
		.sort((a, b) => b.importers - a.importers || a.path.localeCompare(b.path))
		.slice(0, limit);
}

export interface ModuleSummary {
	name: string;
	fileCount: number;
}

/** The module a path belongs to: its first directory, or the first two when the first is a generic container. */
export function moduleOf(filePath: string): string {
	const parts = filePath.split('/');
	if (parts.length <= 1) {
		return '(root)';
	}
	const generic = new Set(['src', 'lib', 'app', 'packages', 'apps', 'services', 'backend', 'frontend', 'server', 'client', 'extensions']);
	return generic.has(parts[0]) && parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

/** Module-level summary: file counts, the import edges between modules, and a layer order when the modules form no cycle. */
export function moduleMap(paths: readonly string[], edges: readonly Edge[]): {
	modules: ModuleSummary[];
	edges: Array<{ from: string; to: string; count: number }>;
	layers: string[] | undefined;
} {
	const counts = new Map<string, number>();
	for (const filePath of paths) {
		const name = moduleOf(filePath);
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const between = new Map<string, number>();
	for (const edge of edges) {
		const from = moduleOf(edge.from);
		const to = moduleOf(edge.to);
		if (from === to) {
			continue;
		}
		const key = `${from}\u0000${to}`;
		between.set(key, (between.get(key) ?? 0) + 1);
	}
	const moduleEdges = [...between.entries()].map(([key, count]) => {
		const [from, to] = key.split('\u0000');
		return { from, to, count };
	}).sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
	return {
		modules: [...counts.entries()].map(([name, fileCount]) => ({ name, fileCount })).sort((a, b) => b.fileCount - a.fileCount || a.name.localeCompare(b.name)),
		edges: moduleEdges,
		layers: layerOrder([...counts.keys()], moduleEdges),
	};
}

/** Modules ordered so that each one only depends on later ones. Undefined when the module graph has a cycle. */
function layerOrder(names: string[], edges: ReadonlyArray<{ from: string; to: string }>): string[] | undefined {
	const outgoing = new Map<string, Set<string>>(names.map(name => [name, new Set<string>()]));
	const incoming = new Map<string, number>(names.map(name => [name, 0]));
	for (const edge of edges) {
		if (!outgoing.get(edge.from)?.has(edge.to)) {
			outgoing.get(edge.from)?.add(edge.to);
			incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
		}
	}
	const ready = names.filter(name => (incoming.get(name) ?? 0) === 0).sort();
	const order: string[] = [];
	while (ready.length > 0) {
		const name = ready.shift() as string;
		order.push(name);
		for (const target of [...(outgoing.get(name) ?? [])].sort()) {
			const left = (incoming.get(target) ?? 1) - 1;
			incoming.set(target, left);
			if (left === 0) {
				ready.push(target);
			}
		}
	}
	return order.length === names.length ? order : undefined;
}
