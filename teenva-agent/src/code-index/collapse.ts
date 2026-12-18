/**
 * Collapse retrieved hits that cover the same code (3.11.F2). Pure: no database, no clock, no network.
 *
 * A query returns a child chunk, the parent that was expanded from it, an FTS hit on the same chunk and a
 * symbol hit on the same line. Sent to a model as is, that is the same lines three times. `collapseHits`
 * merges the overlapping or adjacent spans of one file, keeps the best score, remembers every lane that
 * matched, prefers the parent over the children it contains, and caps how many hits one file may take.
 */

import type { CodeIndexHit } from './store.ts';

type Lane = CodeIndexHit['lane'];

export interface CollapseOptions {
	/** Most hits kept per file after merging. Default 3. Zero, a negative or a non-finite value means no cap. */
	perFileCap?: number;
	/** Most hits returned. Default: no limit. */
	maxHits?: number;
	/** Last line of a hit that has no `endLine`, when the caller can look it up (for example from the symbol table). */
	resolveEnd?: (hit: CodeIndexHit) => number | undefined;
}

/** A hit after collapsing. `lanes` lists every lane that matched this span, best match first; `merged` counts the hits folded into it. */
export type CollapsedHit = CodeIndexHit & { lanes?: Lane[]; merged?: number };

export const DEFAULT_PER_FILE_CAP = 3;

/**
 * Keep context neighbours (lane `related`: imports, tests, siblings) from outranking the best retrieved hits.
 *
 * A neighbour is scored from the hit it was found through (0.75 per hop), and RRF scores of ranks 1 to 10 are close
 * together, so an un-capped neighbour of the top hit outscores the real answers at ranks 3 to 10. Neighbours are
 * context for the model, not answers to the query. They keep their relative order, and none scores above the
 * `protect`-th best retrieved hit, so the first `protect` slots belong to retrieved hits and neighbours only fill
 * the tail. Returns a new list sorted by score (stable). Without neighbours, or with fewer retrieved hits than
 * `protect`, the weakest retrieved hit is the limit.
 */
export function demoteRelated<T extends CodeIndexHit>(hits: readonly T[], protect = Number.POSITIVE_INFINITY): T[] {
	const retrieved = hits.filter(hit => hit.lane !== 'related').map(hit => hit.score).sort((a, b) => b - a);
	if (retrieved.length === 0) {
		return [...hits];
	}
	const floor = retrieved[Math.min(retrieved.length, Math.max(1, Math.floor(protect))) - 1];
	const topRelated = hits.reduce((best, hit) => (hit.lane === 'related' ? Math.max(best, hit.score) : best), 0);
	if (topRelated <= 0 || topRelated < floor) {
		return [...hits];
	}
	const ratio = (floor * 0.99) / topRelated;
	return hits
		.map((hit, index) => ({ hit: hit.lane === 'related' ? { ...hit, score: hit.score * ratio } : hit, index }))
		.sort((a, b) => b.hit.score - a.hit.score || a.index - b.index)
		.map(entry => entry.hit);
}

/** How a hit relates to the identifier a usage query asks about. */
export type UsageRole = 'definition' | 'reference' | 'other';

/** Env switch: `TEENVA_USAGE_ORDER=off` keeps the fused order for usage queries (default on). */
export function usageOrderEnabled(): boolean {
	return !(typeof process !== 'undefined' && process.env?.TEENVA_USAGE_ORDER?.trim().toLowerCase() === 'off');
}

/**
 * Usage ordering ("who calls X", "references to X"): the definition of X is not what the user asked for, the call
 * sites are. The symbol lane and the ref lane both return the definition first, so it fuses to rank 1. Definition hits
 * move to just after the last reference hit; nothing else moves and nothing is dropped (the definition is still a
 * correct answer for some questions). Without both a definition and a reference hit the list is returned unchanged.
 * Scores of moved hits are capped at the last reference hit's score so the order survives a later sort by score.
 */
export function demoteDefinitions<T extends CodeIndexHit>(hits: readonly T[], roleOf: (hit: T) => UsageRole): T[] {
	const roles = hits.map(roleOf);
	if (!roles.includes('definition') || !roles.includes('reference')) {
		return [...hits];
	}
	const lastReference = roles.lastIndexOf('reference');
	// Already below every reference: nothing to do.
	if (roles.indexOf('definition') > lastReference) {
		return [...hits];
	}
	const definitions = hits.filter((_, index) => roles[index] === 'definition');
	const rest = hits.filter((_, index) => roles[index] !== 'definition');
	const anchor = hits[lastReference];
	const insertAt = rest.indexOf(anchor) + 1;
	const moved = definitions.map(hit => (hit.score > anchor.score ? { ...hit, score: anchor.score } : hit));
	return [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)];
}

/** Env switch: `TEENVA_PATH_PIN=off` skips the exact-path pin (default on). */
export function pathPinEnabled(): boolean {
	return !(typeof process !== 'undefined' && process.env?.TEENVA_PATH_PIN?.trim().toLowerCase() === 'off');
}

/**
 * Put the hits of files that match the query's path exactly (whole path, path suffix, basename with or without its
 * extension) first, keeping the relative order inside both groups. Weighted fusion flattens the path lane's score margin
 * to a rank, so a neural or full-text hit on a longer name can otherwise take rank 1 from the file that was named.
 * Files in `exact` that have no hit get a path hit built by `fallback` (at most `maxInsert`). Pure otherwise.
 */
export function pinExactPaths<T extends CodeIndexHit>(
	hits: readonly T[],
	exact: readonly string[],
	fallback: (path: string) => T,
	maxInsert = 3,
): T[] {
	if (exact.length === 0) {
		return [...hits];
	}
	const wanted = new Set(exact);
	const pinned = hits.filter(hit => wanted.has(hit.path));
	const rest = hits.filter(hit => !wanted.has(hit.path));
	const have = new Set(pinned.map(hit => hit.path));
	const top = hits.length > 0 ? hits[0].score : 0;
	let inserted = 0;
	for (const filePath of exact) {
		if (inserted >= maxInsert) {
			break;
		}
		if (!have.has(filePath)) {
			have.add(filePath);
			pinned.push({ ...fallback(filePath), score: top });
			inserted++;
		}
	}
	const floor = rest.length > 0 ? rest[0].score : 0;
	return [...pinned.map(hit => (hit.score < floor ? { ...hit, score: floor } : hit)), ...rest];
}

/** Env switch: `TEENVA_TAIL_KEEP=off` skips the tail guarantee (default on). */
export function tailKeepEnabled(): boolean {
	return !(typeof process !== 'undefined' && process.env?.TEENVA_TAIL_KEEP?.trim().toLowerCase() === 'off');
}

/**
 * Keep the tail of the list for hits a balanced fusion already ranks inside the top `limit`.
 *
 * The class-weighted fusion can give one lane a weight above the other (concept: neural 1.5 against 1), and RRF scores
 * come from ranks only, so the ten best neural hits then outrank a lexical hit at rank 2 and push it out of the list
 * (`lexical+neural` at equal weight keeps it at rank 8). `keepTail` takes the final list and `balanced`, the equal-weight
 * fusion: every file of `balanced`'s first `limit` hits that is missing from the list takes a slot from the bottom of
 * the list, never one of the first `protect` slots and never a file `balanced` also ranks in its first `limit`, at most
 * `maxSwaps` times. Ranks above `protect` are untouched, so Recall@5 and Recall@1 cannot change.
 */
export function keepTail<T extends CodeIndexHit>(
	ranked: readonly T[],
	balanced: readonly T[],
	limit: number,
	protect = 5,
	maxSwaps = 3,
): T[] {
	const out = [...ranked];
	if (out.length === 0 || balanced.length === 0 || limit <= protect) {
		return out;
	}
	const wanted = balanced.slice(0, limit);
	const wantedPaths = new Set(wanted.map(hit => hit.path));
	const present = new Set(out.map(hit => hit.path));
	const missing: T[] = [];
	for (const hit of wanted) {
		if (!present.has(hit.path) && !missing.some(item => item.path === hit.path)) {
			missing.push(hit);
		}
	}
	let swaps = 0;
	for (const hit of missing) {
		if (swaps >= maxSwaps) {
			break;
		}
		if (out.length < limit) {
			out.push(hit);
			swaps++;
			continue;
		}
		let victim = -1;
		for (let index = out.length - 1; index >= protect; index--) {
			if (!wantedPaths.has(out[index].path)) {
				victim = index;
				break;
			}
		}
		if (victim < 0) {
			break;
		}
		const floor = out[victim].score;
		out.splice(victim, 1);
		out.push({ ...hit, score: Math.min(hit.score, floor) });
		swaps++;
	}
	return out;
}

interface Item {
	hit: CodeIndexHit;
	start: number;
	end: number;
	/** The end is known (from the hit or the resolver), not guessed as a single line. */
	explicit: boolean;
	index: number;
}

interface Cluster {
	items: Item[];
	start: number;
	end: number;
	/** Every item has an explicit span whose text has exactly one line per line of the span, so texts can be stitched. */
	stitchable: boolean;
}

export function collapseHits(hits: readonly CodeIndexHit[], options: CollapseOptions = {}): CollapsedHit[] {
	if (hits.length === 0) {
		return [];
	}
	const cap = options.perFileCap === undefined ? DEFAULT_PER_FILE_CAP : options.perFileCap;
	const byPath = new Map<string, Item[]>();
	hits.forEach((hit, index) => {
		const item = toItem(hit, index, options.resolveEnd);
		const group = byPath.get(hit.path);
		if (group) {
			group.push(item);
		} else {
			byPath.set(hit.path, [item]);
		}
	});

	const kept: Array<{ hit: CollapsedHit; index: number }> = [];
	for (const items of byPath.values()) {
		const merged = clusterItems(items).map(resolveCluster);
		merged.sort((a, b) => b.hit.score - a.hit.score || a.index - b.index);
		kept.push(...(Number.isFinite(cap) && cap > 0 ? merged.slice(0, Math.floor(cap)) : merged));
	}
	kept.sort((a, b) => b.hit.score - a.hit.score || a.index - b.index);
	const max = options.maxHits;
	const limited = max !== undefined && Number.isFinite(max) && max >= 0 ? kept.slice(0, Math.floor(max)) : kept;
	return limited.map(entry => entry.hit);
}

function toItem(hit: CodeIndexHit, index: number, resolveEnd?: (hit: CodeIndexHit) => number | undefined): Item {
	const start = hit.startLine;
	let end = hit.endLine;
	if (typeof end !== 'number' || !Number.isFinite(end) || end < start) {
		const resolved = resolveEnd?.(hit);
		end = typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= start ? resolved : undefined;
	}
	return { hit, start, end: end ?? start, explicit: end !== undefined, index };
}

function lineCount(text: string): number {
	return text.replace(/\n+$/, '').split('\n').length;
}

function isConsistent(item: Item): boolean {
	return item.explicit && item.hit.text.length > 0 && lineCount(item.hit.text) === item.end - item.start + 1;
}

function clusterItems(items: Item[]): Cluster[] {
	const sorted = [...items].sort((a, b) =>
		a.start - b.start || b.end - a.end || b.hit.score - a.hit.score || a.index - b.index);
	const clusters: Cluster[] = [];
	for (const item of sorted) {
		const current = clusters[clusters.length - 1];
		if (current && item.start <= current.end) {
			current.items.push(item);
			current.end = Math.max(current.end, item.end);
			current.stitchable = current.stitchable && isConsistent(item);
		} else if (current && item.start === current.end + 1 && current.stitchable && isConsistent(item)) {
			// Adjacent spans join only when their texts can be laid end to end without guessing.
			current.items.push(item);
			current.end = item.end;
		} else {
			clusters.push({ items: [item], start: item.start, end: item.end, stitchable: isConsistent(item) });
		}
	}
	return clusters;
}

function bestOf(items: readonly Item[]): Item {
	return items.reduce((best, item) =>
		item.hit.score > best.hit.score
			|| (item.hit.score === best.hit.score && (item.end - item.start > best.end - best.start || (item.end - item.start === best.end - best.start && item.index < best.index)))
			? item
			: best);
}

function unionLanes(primary: Lane, items: readonly Item[]): Lane[] {
	const lanes: Lane[] = [primary];
	for (const item of [...items].sort((a, b) => b.hit.score - a.hit.score || a.index - b.index)) {
		if (!lanes.includes(item.hit.lane)) {
			lanes.push(item.hit.lane);
		}
	}
	return lanes;
}

function resolveCluster(cluster: Cluster): { hit: CollapsedHit; index: number } {
	const { items } = cluster;
	const firstIndex = Math.min(...items.map(item => item.index));
	const only = items[0];
	if (items.length === 1) {
		return { hit: only.explicit && only.hit.endLine !== only.end ? { ...only.hit, endLine: only.end } : only.hit, index: firstIndex };
	}
	const score = Math.max(...items.map(item => item.hit.score));
	// A hit whose span covers the whole cluster is the parent of the rest: keep it, fold the children into it.
	const containers = items.filter(item => item.start === cluster.start && item.end === cluster.end);
	if (containers.length > 0) {
		const parent = containers.reduce((best, item) =>
			(item.hit.lane === 'parent' && best.hit.lane !== 'parent') || (item.hit.lane === best.hit.lane && item.hit.score > best.hit.score) ? item : best);
		const spanKnown = parent.explicit || cluster.end > cluster.start;
		return {
			hit: {
				...parent.hit,
				score,
				...(spanKnown ? { endLine: cluster.end } : {}),
				lanes: unionLanes(parent.hit.lane, items),
				merged: items.length,
			},
			index: firstIndex,
		};
	}
	if (cluster.stitchable) {
		const best = bestOf(items);
		const lines: Array<string | undefined> = new Array(cluster.end - cluster.start + 1).fill(undefined);
		for (const item of [...items].sort((a, b) => a.start - b.start)) {
			item.hit.text.replace(/\n+$/, '').split('\n').forEach((line, offset) => {
				const slot = item.start - cluster.start + offset;
				if (lines[slot] === undefined) {
					lines[slot] = line;
				}
			});
		}
		return {
			hit: {
				...best.hit,
				startLine: cluster.start,
				endLine: cluster.end,
				text: lines.map(line => line ?? '').join('\n'),
				score,
				lanes: unionLanes(best.hit.lane, items),
				merged: items.length,
			},
			index: firstIndex,
		};
	}
	// Partial overlap whose texts cannot be stitched: the best hit stands for the span, the others only add their lanes.
	const best = bestOf(items);
	return {
		hit: {
			...best.hit,
			score,
			...(best.explicit ? { endLine: best.end } : {}),
			lanes: unionLanes(best.hit.lane, items),
			merged: items.length,
		},
		index: firstIndex,
	};
}
