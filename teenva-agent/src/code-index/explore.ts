import { CHARS_PER_TOKEN, estimateTokens, packContext, type OutlineLine, type PackResult } from './context-pack.ts';
import type { CodeIndexHit } from './store.ts';

/**
 * Iterative multi-hop retrieval, run entirely in code with no model calls.
 *
 *   round 0  retrieve for the question (and for any symbols the model asked to follow), pack the best hits
 *   round n  read the packed source, find identifiers it uses that are defined elsewhere and not shown yet,
 *            look up their definitions, add them, pack again under the same shared budget
 *
 * Bounded on purpose: at most `EXPLORE_MAX_ROUNDS` follow-up rounds, at most `EXPLORE_MAX_FOLLOW` new symbols per
 * round, and one token budget for the whole answer. The result ends with a short `Next steps` list so the calling
 * model can continue with `follow` symbols of its own choosing.
 */

export const EXPLORE_MAX_ROUNDS = 2;
export const EXPLORE_MAX_FOLLOW = 3;
export const EXPLORE_DEFAULT_BUDGET = 5000;
/** Identifier lookups tried per round while looking for `EXPLORE_MAX_FOLLOW` that resolve. Bounds the work. */
const LOOKUPS_PER_ROUND = 10;
const TAIL_RESERVE_TOKENS = 320;
const TAIL_MAX_CHARS = 1000;
const TOP_FIRST = 4;
const RETRIEVE_LIMIT = 10;
const FOLLOW_REQUEST_CAP = EXPLORE_MAX_FOLLOW * 2;

export interface ExploreDeps {
	/** Ranked retrieval for a free-text query. */
	retrieve(query: string, limit: number): Promise<readonly CodeIndexHit[]> | readonly CodeIndexHit[];
	/** Exact definitions of a name, with `endLine` when known. Falls back to `retrieve` filtered to the exact symbol. */
	define?(name: string): Promise<readonly CodeIndexHit[]> | readonly CodeIndexHit[];
	readSpan: (path: string, start: number, end: number) => string | undefined;
	outline?: (path: string) => readonly OutlineLine[] | undefined;
}

export interface ExploreInput {
	question: string;
	/** Symbols the model wants expanded, from a previous call's Next steps. */
	follow?: readonly string[];
	tokenBudget?: number;
	maxRounds?: number;
	maxFollowPerRound?: number;
}

export interface ExploreResult {
	text: string;
	tokens: number;
	/** Follow-up rounds that added something. */
	rounds: number;
	/** Symbols pulled in automatically or on request, in order. */
	followed: string[];
	nextSteps: string[];
	pack: PackResult;
}

const KEYWORDS = new Set([
	'abstract', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'else', 'enum', 'export',
	'extends', 'false', 'final', 'finally', 'from', 'function', 'implements', 'import', 'interface', 'internal', 'let', 'namespace', 'new', 'null',
	'number', 'override', 'package', 'private', 'protected', 'public', 'readonly', 'return', 'static', 'string', 'super', 'switch', 'this', 'throw',
	'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield', 'self', 'None', 'True', 'False', 'print', 'lambda',
	'Promise', 'Array', 'Object', 'String', 'Number', 'Boolean', 'Error', 'Record', 'Partial', 'Readonly', 'Map', 'Set', 'Date', 'JSON', 'Math',
	'console', 'require', 'module', 'exports', 'process', 'Buffer', 'Symbol', 'RegExp', 'Function', 'Iterable', 'Promise',
]);

/**
 * Identifiers in `text` that look like project symbols (camelCase, PascalCase, snake_case) and are not
 * language words, ranked by how often they occur. Pure.
 */
export function referencedIdentifiers(text: string, exclude: ReadonlySet<string> = new Set()): string[] {
	const counts = new Map<string, number>();
	for (const match of text.matchAll(/[A-Za-z_$][A-Za-z0-9_$]{3,}/g)) {
		const word = match[0];
		if (KEYWORDS.has(word) || exclude.has(word) || exclude.has(word.toLowerCase())) {
			continue;
		}
		const looksLikeSymbol = /[a-z][A-Z]/.test(word) || /^[A-Z][a-z]/.test(word) || /[A-Za-z]_[A-Za-z]/.test(word) || /^[A-Z][A-Z0-9_]{3,}$/.test(word);
		if (!looksLikeSymbol) {
			continue;
		}
		counts.set(word, (counts.get(word) ?? 0) + 1);
	}
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
		.map(([word]) => word);
}

/** Merge ranked lists by reciprocal rank, keeping the first copy of each span. Earlier lists win ties. */
export function mergeRankedHits(lists: ReadonlyArray<readonly CodeIndexHit[]>, k = 60): CodeIndexHit[] {
	const scores = new Map<string, { hit: CodeIndexHit; score: number; order: number }>();
	let order = 0;
	for (const list of lists) {
		list.forEach((hit, rank) => {
			const key = `${hit.path}:${hit.startLine}:${hit.symbol}`;
			const entry = scores.get(key);
			const gain = 1 / (k + rank + 1);
			if (entry) {
				entry.score += gain;
			} else {
				scores.set(key, { hit, score: gain, order: order++ });
			}
		});
	}
	return [...scores.values()].sort((a, b) => b.score - a.score || a.order - b.order).map(entry => entry.hit);
}

function overlapsShown(hit: CodeIndexHit, pack: PackResult): boolean {
	return pack.snippets.some(snippet => snippet.path === hit.path
		&& hit.startLine >= snippet.startLine && hit.startLine <= snippet.endLine);
}

function exactDefinitions(name: string, hits: readonly CodeIndexHit[]): CodeIndexHit[] {
	const wanted = name.toLowerCase();
	return hits.filter(hit => hit.symbol.toLowerCase() === wanted || hit.symbol.toLowerCase().endsWith(`.${wanted}`));
}

export async function exploreCode(input: ExploreInput, deps: ExploreDeps): Promise<ExploreResult> {
	const budget = Math.max(400, Math.floor(input.tokenBudget ?? EXPLORE_DEFAULT_BUDGET));
	const maxRounds = Math.max(0, Math.min(input.maxRounds ?? EXPLORE_MAX_ROUNDS, EXPLORE_MAX_ROUNDS));
	const maxFollow = Math.max(1, Math.min(input.maxFollowPerRound ?? EXPLORE_MAX_FOLLOW, EXPLORE_MAX_FOLLOW));
	const packBudget = Math.max(200, budget - TAIL_RESERVE_TOKENS);
	const question = input.question.trim();
	const queried = new Set<string>();
	const followed: string[] = [];
	const lookup = async (name: string): Promise<CodeIndexHit[]> => {
		const found = deps.define ? await deps.define(name) : await deps.retrieve(name, 8);
		return exactDefinitions(name, found).slice(0, 2);
	};

	// Round 0: what the model asked about, then the symbols it asked to follow.
	const lists: CodeIndexHit[][] = [];
	const requested = (input.follow ?? []).map(item => item.trim()).filter(Boolean).slice(0, FOLLOW_REQUEST_CAP);
	const requestedHits: CodeIndexHit[] = [];
	for (const name of requested) {
		queried.add(name.toLowerCase());
		let defs = await lookup(name);
		if (defs.length === 0) {
			defs = [...await deps.retrieve(name, 4)].slice(0, 2);
		}
		if (defs.length > 0) {
			followed.push(name);
			requestedHits.push(...defs);
		}
	}
	if (question) {
		lists.push([...await deps.retrieve(question, RETRIEVE_LIMIT)]);
	}
	// A symbol the model asked for goes first: it already decided that is where to look.
	let ranked = mergeRankedHits(requestedHits.length > 0 ? [requestedHits, ...lists] : lists);
	const everything = new Map<string, CodeIndexHit>();
	const remember = (hits: readonly CodeIndexHit[]) => {
		for (const hit of hits) {
			everything.set(`${hit.path}:${hit.startLine}:${hit.symbol}`, hit);
		}
	};
	remember(ranked);

	const pack = (hits: readonly CodeIndexHit[]) => packContext(hits, { tokenBudget: packBudget, readSpan: deps.readSpan, outline: deps.outline });
	let packed = pack(ranked);
	let rounds = 0;
	let leftover: string[] = [];
	for (let round = 1; round <= maxRounds && packed.snippets.length > 0; round++) {
		const shown = packed.snippets.map(snippet => snippet.text).join('\n');
		const own = new Set(packed.snippets.flatMap(snippet => snippet.symbol.toLowerCase().split(/[.\s]+/)).filter(Boolean));
		const candidates = referencedIdentifiers(shown, new Set([...own, ...queried])).slice(0, LOOKUPS_PER_ROUND);
		const added: CodeIndexHit[] = [];
		const names: string[] = [];
		leftover = [];
		for (const name of candidates) {
			queried.add(name.toLowerCase());
			if (names.length >= maxFollow) {
				leftover.push(name);
				continue;
			}
			const defs = (await lookup(name)).filter(hit => !overlapsShown(hit, packed));
			if (defs.length === 0) {
				continue;
			}
			names.push(name);
			added.push(...defs);
		}
		if (added.length === 0) {
			break;
		}
		rounds++;
		followed.push(...names);
		remember(added);
		// New definitions slot in after the strongest direct hits and before the long tail, so they get budget.
		ranked = [...ranked.slice(0, TOP_FIRST), ...added, ...ranked.slice(TOP_FIRST)];
		packed = pack(ranked);
	}

	const nextSteps = buildNextSteps([...everything.values()], packed, leftover);
	const tail = formatTail(followed, nextSteps);
	const text = [packed.text, tail].filter(Boolean).join('\n\n');
	return { text, tokens: estimateTokens(text), rounds, followed, nextSteps, pack: packed };
}

function buildNextSteps(hits: readonly CodeIndexHit[], pack: PackResult, leftover: readonly string[]): string[] {
	const shownFiles = new Set(pack.files.map(file => file.path));
	const steps: string[] = [];
	const seen = new Set<string>();
	const unexplored = [...hits].sort((a, b) => b.score - a.score);
	for (const hit of unexplored) {
		if (shownFiles.has(hit.path) || seen.has(hit.path) || steps.length >= 4) {
			continue;
		}
		seen.add(hit.path);
		const why = hit.reason ?? (hit.lane === 'related' || hit.lane === 'graph' ? hit.text.split('\n')[0].slice(0, 80) : `matched ${hit.symbol}`);
		steps.push(`${hit.path} (${why}); read it, or explore_code with follow ["${hit.symbol.split('.').pop()}"]`);
	}
	if (leftover.length > 0) {
		steps.push(`explore_code with follow ${JSON.stringify(leftover.slice(0, 5))} to open symbols used above that are not shown`);
	}
	return steps.slice(0, 5);
}

function formatTail(followed: readonly string[], nextSteps: readonly string[]): string {
	const lines: string[] = [];
	if (followed.length > 0) {
		lines.push(`Followed: ${followed.join(', ')}`);
	}
	if (nextSteps.length > 0) {
		lines.push('Next steps:', ...nextSteps.map(step => `- ${step}`));
	}
	const text = lines.join('\n');
	if (text.length <= TAIL_MAX_CHARS) {
		return text;
	}
	// Cut on a line boundary.
	const kept: string[] = [];
	let used = 0;
	for (const line of lines) {
		if (used + line.length + 1 > TAIL_MAX_CHARS) {
			break;
		}
		kept.push(line);
		used += line.length + 1;
	}
	return kept.join('\n');
}

/** Characters available for the tail inside the shared budget. Exported for the host's budget display. */
export const EXPLORE_TAIL_CHARS = Math.floor(TAIL_RESERVE_TOKENS * CHARS_PER_TOKEN);
