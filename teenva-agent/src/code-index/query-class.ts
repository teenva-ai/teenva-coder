/**
 * Query understanding for the local retrieval pipeline.
 *
 * Pure and offline: no index, no network. `classifyQuery` sorts a query into one of five classes
 * (precedence error > path > usage > identifier > concept), pulls out identifier-looking tokens, file
 * paths and quoted or error phrases, and produces a light rewrite for the lexical lanes. The class picks
 * the RRF lane weights (`LANE_WEIGHTS`). The backend has a Python twin; both must pass
 * `test/fixtures/query-classes.json`.
 */

export type QueryClass = 'identifier' | 'path' | 'error' | 'usage' | 'concept';

export type RetrievalLane = 'path' | 'symbol' | 'fts' | 'hash' | 'graph' | 'ref' | 'neural';

export type LaneWeights = Record<RetrievalLane, number>;

export type LaneWeightOverrides = Partial<Record<QueryClass, Partial<LaneWeights>>>;

export interface ClassifiedQuery {
	class: QueryClass;
	/** Identifier-looking tokens (camelCase, PascalCase, snake_case, dotted and `::` parts), in query order. */
	identifiers: string[];
	/** File paths mentioned in the query, normalised to forward slashes. */
	paths: string[];
	/** Quoted text or error message, when there is one. */
	phrase?: string;
	/** The query with stop words and question scaffolding dropped, for the lexical lanes. Never empty. */
	rewritten: string;
	/** Content words of the query (stop words dropped), used when no identifier is present. */
	terms: string[];
}

/**
 * RRF multiplier per lane and class. A weight of 0 means the lane is not queried at all.
 *
 * Re-tuned 17 Dec 2026 ("Weight tuning, editor" in docs/teenva-agent/evals/rag-eval.md). Candidates came from the offline
 * sweep (`npm run retrieval:sweep`, now ordered like production), the choice was made on the 91 train questions through
 * the full `queryAsync` (usage ordering and path pin on), accepted only if no holdout number (66 q: `web` 46, `py2` 20)
 * dropped, neural on and neural off, overall or per class, and the result was identical on a second neural-on run.
 * Weights must serve both tiers: a lane at 0 here is what the neural-off user already has.
 *
 * Changed: usage neural 0.7 -> 0, error neural 1 -> 0.3, concept symbol 1 -> 0.5. Everything else was left because
 * nothing beat it (identifier, path: 100% / 1.000 on every split, both tiers).
 *  - usage neural 0 (neural on, full pipeline): train MRR 0.771 -> 0.969, holdout 0.909 -> 0.955, R@5 100% unchanged,
 *    7 questions move from rank 2 or 3 to rank 1, none moves down. The two-stage RRF (lexical fusion, then neural at
 *    [1, w]) lets any neural weight above ~0.02 lift a call site that is also a neural hit over the best lexical
 *    one, so "who calls X" lost its order; neural off is unaffected (this is its table). 0.3 gets 0.042 of the 0.198.
 *  - error neural 0.3: train MRR 0.917 -> 1.000 (two questions rank 3 -> 1), holdout error R@5 76.9 -> 84.6 ("Error: Function has
 *    no transcribed input" rank 6 -> 4). 0 does the same on train and is 2 ranks better on that one holdout question but
 *    drops the safety net for paraphrased messages; 0.5 and 0.7 keep only part of the train gain.
 *  - concept symbol 0.5 (neural off: train q044 rank 2 -> 1, holdout h061 rank 3 -> 1; neural on: no question moves).
 *    Marginal (two questions) and kept only because it moves nothing for the worse in any of the four runs.
 * Rejected: usage neural 0.3/0.5 (smaller gain), error neural 0.5/0.7, identifier neural 0.3 (fixes the fusion rank of
 * h001 "acquireWakeLock", already rank 1 after the rerank, so nothing changes in production), concept neural 1 (holdout R@5
 * -25 points, h033 and h036 fall out of the top 5), concept neural 3 (train MRR +0.017, holdout -0.008), concept neural 2 (no
 * question moves), concept hash 0 / 0.1 / 0.2 / 0.3 and fts 1 / 3 (train MRR up with neural off but holdout MRR down by one rank,
 * or train concept R@5 -3.4 points), the sweep's concept fts 0.7 + hash 1.5 (train R@5 -3.4, holdout MRR down).
 * Unverified through the full pipeline: nothing accepted; fusion-level sweep numbers are not used as evidence.
 */
export const LANE_WEIGHTS: Readonly<Record<QueryClass, Readonly<LaneWeights>>> = {
	// path 1.5→1.7 (18 Dec 2026): harness wrong_file failures often need the defining file earlier on
	// identifier queries; symbol stays dominant. Override further with TEENVA_CODER_LANE_WEIGHTS.
	identifier: { path: 1.7, symbol: 3, fts: 1, hash: 0, graph: 0.5, ref: 1.5, neural: 0.7 },
	path: { path: 3, symbol: 1, fts: 0.7, hash: 0, graph: 1.5, ref: 0, neural: 0.3 },
	error: { path: 0.3, symbol: 0.7, fts: 3, hash: 0, graph: 0, ref: 1, neural: 0.3 },
	// path 0.7→1.0: usage questions ("who calls X") still prefer ref/symbol, but keep the home file in view.
	usage: { path: 1, symbol: 2, fts: 1, hash: 0, graph: 1.5, ref: 3, neural: 0 },
	// Tuned on the 91-question eval (17 Dec 2026): the hash lane is weak (R@5 35%), so it must not outrank full-text hits.
	// Neural is 1.5 here and 2 on the server: the editor's int8 ANN is less exact than the server scan, and many error
	// questions written as plain sentences are classed concept, so a lower neural weight keeps them on the full-text hits
	// (editor eval: Recall@5 90.1 -> 91.2, Recall@10 90.1 -> 93.4; on the server the same change costs 14 points of concept).
	// Re-checked on train + holdout, neural on and off (see above): neural 1 / 2 / 3, hash 0 / 0.1 / 0.2 / 0.3 / 1.5, fts 0.7 /
	// 1 / 3 and path / ref / graph at 0 do not beat this row; only symbol 0.5 did, marginally.
	concept: { path: 1, symbol: 0.5, fts: 2, hash: 0.5, graph: 0.5, ref: 0.5, neural: 1.5 },
};

const LANES: readonly RetrievalLane[] = ['path', 'symbol', 'fts', 'hash', 'graph', 'ref', 'neural'];

let envCache: { raw: string; parsed: LaneWeightOverrides } | undefined;

function parseOverrides(raw: string): LaneWeightOverrides {
	if (envCache && envCache.raw === raw) {
		return envCache.parsed;
	}
	let parsed: LaneWeightOverrides = {};
	try {
		const value: unknown = JSON.parse(raw);
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			parsed = sanitizeOverrides(Object.fromEntries(Object.entries(value)));
		}
	} catch {
		parsed = {};
	}
	envCache = { raw, parsed };
	return parsed;
}

function sanitizeOverrides(input: Record<string, unknown>): LaneWeightOverrides {
	const out: LaneWeightOverrides = {};
	for (const cls of Object.keys(LANE_WEIGHTS) as QueryClass[]) {
		const row = input[cls];
		if (!row || typeof row !== 'object' || Array.isArray(row)) {
			continue;
		}
		const entries = Object.fromEntries(Object.entries(row));
		const clean: Partial<LaneWeights> = {};
		for (const lane of LANES) {
			const weight = entries[lane];
			if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 0) {
				clean[lane] = weight;
			}
		}
		out[cls] = clean;
	}
	return out;
}

/**
 * Lane weights for a class: the defaults, then the `TEENVA_CODER_LANE_WEIGHTS` env JSON
 * (for example `{"identifier":{"symbol":4}}`), then the explicit overrides argument.
 */
export function resolveLaneWeights(cls: QueryClass, overrides?: LaneWeightOverrides | Partial<LaneWeights>): LaneWeights {
	const merged: LaneWeights = { ...LANE_WEIGHTS[cls] };
	const raw = typeof process !== 'undefined' ? process.env?.TEENVA_CODER_LANE_WEIGHTS : undefined;
	if (raw) {
		Object.assign(merged, parseOverrides(raw)[cls]);
	}
	if (overrides) {
		const flat = isFlatOverrides(overrides) ? sanitizeFlat(overrides) : sanitizeOverrides({ ...overrides })[cls];
		Object.assign(merged, flat);
	}
	return merged;
}

/**
 * Flat (`{symbol: 7}`, one class's lanes) or nested per class (`{identifier: {symbol: 9}}`)? `path` is both a class and a
 * lane name, so the key alone cannot tell: `{path: {symbol: 1}}` is the nested form for the path class and `{path: 2}` the
 * flat form for the path lane. The value decides: a number under a lane name makes it flat, an object under a class name
 * makes it nested. (Before this, any `path` key made the table flat and a nested path-class override was silently dropped.)
 */
function isFlatOverrides(value: LaneWeightOverrides | Partial<LaneWeights>): value is Partial<LaneWeights> {
	return LANES.some(lane => typeof (value as Record<string, unknown>)[lane] === 'number');
}

function sanitizeFlat(value: Partial<LaneWeights>): Partial<LaneWeights> {
	const out: Partial<LaneWeights> = {};
	for (const lane of LANES) {
		const weight = value[lane];
		if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 0) {
			out[lane] = weight;
		}
	}
	return out;
}

const STOP_WORDS = new Set([
	'where', 'what', 'how', 'why', 'when', 'which', 'who', 'whom', 'whose', 'the', 'a', 'an', 'and', 'or', 'of', 'to',
	'in', 'on', 'at', 'by', 'for', 'with', 'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did',
	'we', 'our', 'us', 'you', 'your', 'i', 'me', 'my', 'it', 'its', 'this', 'that', 'these', 'those', 'can', 'could',
	'should', 'would', 'will', 'shall', 'may', 'might', 'please', 'show', 'tell', 'about', 'there', 'here', 'into', 'as',
	'if', 'then', 'than', 'also', 'just', 'any', 'all', 'some', 'explain', 'happens', 'happen', 'has', 'have', 'had',
]);

/** Words that introduce a declaration; they are noise for lexical lanes and make the next token the identifier. */
const DECLARATION_WORDS = new Set([
	'class', 'def', 'function', 'fn', 'func', 'interface', 'type', 'struct', 'enum', 'trait', 'const', 'let', 'var',
	'method', 'impl', 'async', 'export', 'public', 'private', 'static', 'symbol', 'definition', 'define', 'defined',
	'declaration', 'declared', 'implementation', 'implemented', 'find', 'open', 'goto', 'go', 'module', 'object',
]);

const USAGE_WORDS = new Set([
	'usage', 'usages', 'use', 'uses', 'used', 'using', 'reference', 'references', 'referenced', 'caller', 'callers', 'callee',
	'callees', 'calls', 'called', 'call', 'sites', 'site', 'dependents', 'dependent', 'importers', 'imports', 'imported',
	'invoked', 'invokes', 'who', 'every', 'each',
]);

const FILE_EXTENSIONS = new Set([
	'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'pyi', 'rs', 'go', 'java', 'kt', 'kts', 'swift', 'rb', 'php', 'c', 'h',
	'cc', 'cpp', 'hpp', 'cs', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'md', 'mdx', 'txt', 'sql', 'sh', 'bash', 'zsh', 'css',
	'scss', 'less', 'html', 'vue', 'svelte', 'xml', 'ini', 'cfg', 'conf', 'gradle', 'proto', 'sqlite',
	'ipynb', 'dart', 'scala', 'lua', 'ex', 'exs', 'tf', 'csv',
]);

/** `.js` and friends after these names are product names, not files. */
const NOT_A_FILE_STEM = new Set(['node', 'next', 'nuxt', 'vue', 'react', 'express', 'd3', 'three', 'chart', 'socket', 'ember', 'alpine', 'nest', 'backbone', 'angular', 'svelte']);

const BARE_FILE_NAMES = new Set(['Dockerfile', 'Makefile', 'Procfile', 'Jenkinsfile', 'Gemfile', 'Rakefile', 'Vagrantfile', 'Justfile']);
const DOT_FILE = /^\.(?:env[\w.]*|gitignore|gitattributes|npmrc|nvmrc|eslintrc[\w.]*|prettierrc[\w.]*|dockerignore|teenvaignore|editorconfig)$/i;

const KNOWN_DIRS = new Set([
	'src', 'lib', 'app', 'apps', 'test', 'tests', 'docs', 'backend', 'frontend', 'packages', 'extensions', 'scripts', 'bin',
	'cmd', 'pkg', 'internal', 'web', 'server', 'client', 'components', 'utils', 'tools', 'config', 'static', 'public',
	'routers', 'routes', 'models', 'services', 'include', 'vendor', 'build', 'dist', 'out', 'tmp',
]);

const ERRNO = /\b(?:ENOENT|EACCES|EEXIST|EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPERM|EISDIR|ENOTDIR|EMFILE|ENOTEMPTY|EPIPE|ENOMEM|EAGAIN|EBUSY)\b/;
const ERROR_NAME = /\b[A-Za-z_][\w.]*(?:Error|Exception|Rejection|Failure|Fault|Warning)\s*:/;
const STACK_TRACE = /\btraceback\b|most recent call last|\bstack ?trace\b/i;
const STACK_FRAME = /\bat\s+(?:[\w$.<>\[\] ]+\s+)?\(?[^\s()]*:\d+(?::\d+)?\)/;
const ERROR_PHRASE = new RegExp(
	'\\b(?:not found|no such (?:file|table|column|module|directory)|cannot (?:read|find|resolve|import|access|set|get|open|load)|'
		+ "can't (?:find|resolve|import|open|load)|is not defined|is not a function|is not iterable|is undefined|undefined is not|"
		+ 'failed to \\w+|permission denied|timed out|timeout exceeded|segmentation fault|connection refused|out of memory|'
		+ 'unexpected token|does not exist|already exists|database is locked|syntax error|module not found|null pointer|'
		+ 'maximum call stack|panic)\\b',
	'i',
);
const QUESTION_START = /^\s*(?:how|why|what|where|when|which|who|explain|can you|could you|please|add|implement|create|make|build|write|fix)\b/i;
// Plain-sentence error messages ("The request exceeded the model context window", "path is outside the workspace").
// They have no `SomeError:` prefix, so they are told apart from questions and requests by what they say: a state or a
// failure ("is not installed", "has no", "do not match", "exceeded") in a statement that does not start like a request.
const ERROR_PREFIX = /^\s*(?:error|warning|fatal|exception|failed)\s*[:\-]/i;
const MESSAGE_PREDICATE = new RegExp(
	'\\b(?:(?:is|are|was|were)\\s+(?:not|no longer|already|outside|required|busy|invalid|unavailable|missing|unsupported|disabled|too)|'
		+ '(?:has|have)\\s+no|(?:do|does|did|must|cannot|could|can|will|would)\\s+not|'
		+ 'not\\s+(?:recorded|found|supported|allowed|permitted|installed|configured|available|defined|implemented|enabled|valid|set|loaded|running|ready)|'
		+ 'already\\s+(?:used|in use|taken|exists)|matched\\s+\\d+\\s+time|requires?|'
		+ 'exceeded|exceeds|expired|aborted|rejected|refused|ended\\s+(?:before|unexpectedly)|terminated|'
		+ 'no\\s+\\w+(?:\\s+\\w+)?\\s+(?:found|available|provided|specified))\\b',
	'i',
);
const MESSAGE_SENTENCES = /[.!]\s+[A-Z]/;
/** A request or lookup phrased as an instruction ("stop users from ...", "keep edits inside ..."), never a message. */
const IMPERATIVE_START = new RegExp(
	'^\\s*(?:stop|keep|undo|let|speed|work|learn|retry|ask|guess|start|limit|check|show|summari[sz]e|find|list|get|use|prevent|avoid|'
		+ 'ensure|enable|disable|allow|handle|support|track|detect|validate|compute|calculate|convert|parse|load|store|send|read|run|open|'
		+ 'close|remove|delete|update|set|change|move|rename|split|merge|sort|filter|count|log|test|debug|refactor|document|tell|give|'
		+ 'look|search|locate|trace|walk|describe|compare|display|print|return|wrap|route|decide|pick|choose)\\b',
	'i',
);

function looksLikeMessage(text: string): boolean {
	if (ERROR_PREFIX.test(text)) {
		return true;
	}
	if (/\?\s*$/.test(text) || QUESTION_START.test(text) || IMPERATIVE_START.test(text)) {
		return false;
	}
	const words = text.trim().split(/\s+/).length;
	if (words < 3) {
		return false;
	}
	return MESSAGE_PREDICATE.test(text) || (words >= 5 && MESSAGE_SENTENCES.test(text));
}
const USAGE_CUES: readonly RegExp[] = [
	/\b(?:usages?|uses|use sites?|call sites?|callers?|callees?|references?|dependents?|importers?)\s+(?:of|to|for)\b/i,
	/\bwho\s+(?:calls|uses|imports|references|invokes)\b/i,
	/\bwhere\b.*\b(?:used|called|referenced|imported|invoked)\b/i,
	/\b(?:find|show|list)\s+(?:all\s+)?(?:uses|usages|references|callers|calls)\b/i,
	/\b(?:calls|references|imports)\s+(?:to|of)\b/i,
];

const STRONG_CAMEL = /^[a-z_$][a-z0-9_$]*[A-Z][A-Za-z0-9_$]*$/;
const STRONG_PASCAL = /^[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+$/;
const STRONG_SNAKE = /^_*[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+_*$/;
const STRONG_LEADING_UNDERSCORE = /^_+[A-Za-z0-9]+$/;
const IDENT_WORD = /^[A-Za-z_$][\w$]*$/;

interface Token {
	raw: string;
	text: string;
}

function tokenize(text: string): Token[] {
	return text
		.split(/\s+/)
		.map(raw => ({ raw, text: stripWrapping(raw) }))
		.filter(token => token.text.length > 0);
}

function stripWrapping(raw: string): string {
	let value = raw.replace(/^[\s"'`([{<,;!?]+/, '').replace(/[\s"'`)\]}>,;:!?]+$/, '');
	value = value.replace(/\(\)$/, '');
	value = value.replace(/\.+$/, '');
	return value;
}

function isFileExtension(ext: string): boolean {
	return FILE_EXTENSIONS.has(ext.toLowerCase());
}

/** The file path a token stands for, or undefined. Strips `:line:col` suffixes. */
function asPath(token: string, soleToken: boolean): string | undefined {
	let value = token.replace(/#L\d+(?:-L?\d+)?$/, '').replace(/:\d+(?::\d+)?$/, '');
	if (!value || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
		return undefined;
	}
	if (BARE_FILE_NAMES.has(value) || DOT_FILE.test(value)) {
		return value;
	}
	value = value.replace(/\\/g, '/');
	if (value.includes('/')) {
		if (!/^[\w@.~$+\-/[\]]+$/.test(value) || !/[A-Za-z0-9]/.test(value) || value.includes('//')) {
			return undefined;
		}
		const segments = value.split('/').filter(Boolean);
		if (segments.length === 0) {
			return undefined;
		}
		const last = segments[segments.length - 1];
		const hasExt = /\.[A-Za-z0-9]+$/.test(last) && isFileExtension(last.slice(last.lastIndexOf('.') + 1));
		const prosePair = segments.length === 2 && !value.startsWith('/') && !value.startsWith('.') && segments.every(part => /^[a-z]+$/.test(part));
		if (prosePair && !hasExt && !soleToken && !segments.some(part => KNOWN_DIRS.has(part))) {
			return undefined;
		}
		// `./x/y.ts` and `../x/y.ts` stand for the suffix `x/y.ts`: the index holds workspace-relative paths.
		const relative = value.replace(/^(?:\.{1,2}\/)+/, '');
		return relative || undefined;
	}
	const dot = value.lastIndexOf('.');
	if (dot > 0 && dot < value.length - 1) {
		const ext = value.slice(dot + 1);
		const stem = value.slice(0, dot);
		if (isFileExtension(ext) && /^[\w@.-]*[\w-]$/.test(stem) && !NOT_A_FILE_STEM.has(stem.toLowerCase())) {
			return value;
		}
	}
	return undefined;
}

function isStrongIdentifier(token: string): boolean {
	if (token.length < 2) {
		return false;
	}
	if (token.includes('::')) {
		const parts = token.split('::').filter(Boolean);
		return parts.length >= 2 && parts.every(part => IDENT_WORD.test(part));
	}
	if (token.includes('.')) {
		const parts = token.split('.');
		return parts.length >= 2 && parts.every(part => IDENT_WORD.test(part)) && !isFileExtension(parts[parts.length - 1]);
	}
	if (!IDENT_WORD.test(token)) {
		return false;
	}
	return STRONG_CAMEL.test(token)
		|| STRONG_PASCAL.test(token)
		|| STRONG_SNAKE.test(token)
		|| STRONG_LEADING_UNDERSCORE.test(token);
}

function identifierParts(token: string): string[] {
	const parts = token.includes('::') ? token.split('::') : token.includes('.') ? token.split('.') : [token];
	const out = parts.length > 1 ? [token, ...parts] : parts;
	return out.filter(part => part.length >= 2);
}

function quotedPhrase(text: string): string | undefined {
	const candidates: string[] = [];
	for (const match of text.matchAll(/"([^"\n]+)"|`([^`\n]+)`/g)) {
		candidates.push((match[1] ?? match[2] ?? '').trim());
	}
	const whole = /^\s*'([^'\n]+)'\s*$/.exec(text);
	if (whole) {
		candidates.push(whole[1].trim());
	}
	const spaced = candidates.filter(candidate => /\s/.test(candidate));
	if (spaced.length > 0) {
		return spaced.sort((a, b) => b.length - a.length)[0];
	}
	return undefined;
}

/** The message part of an error line: text after `SomeError:` when present, else the whole line, capped to 12 words. */
function errorPhrase(text: string): string {
	const named = ERROR_NAME.exec(text);
	let message = named ? text.slice(named.index + named[0].length) : text;
	message = message.replace(/\s+at\s+.*$/, '').trim();
	if (!message) {
		message = text;
	}
	return message.split(/\s+/).slice(0, 12).join(' ');
}

function isError(text: string): { error: boolean; quoted?: string } {
	const quoted = quotedPhrase(text);
	const wholeQuoted = /^\s*(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`)\s*$/.test(text);
	if (ERROR_NAME.test(text) || ERRNO.test(text) || STACK_TRACE.test(text) || STACK_FRAME.test(text)) {
		return { error: true, quoted };
	}
	if (quoted && (wholeQuoted || !QUESTION_START.test(text))) {
		return { error: true, quoted };
	}
	if (ERROR_PHRASE.test(text) && !QUESTION_START.test(text)) {
		return { error: true, quoted };
	}
	if (looksLikeMessage(text)) {
		return { error: true, quoted };
	}
	return { error: false, quoted };
}

export function classifyQuery(text: string): ClassifiedQuery {
	const trimmed = text.trim();
	if (!trimmed) {
		return { class: 'concept', identifiers: [], paths: [], rewritten: '', terms: [] };
	}
	const tokens = tokenize(trimmed);
	const soleToken = tokens.length === 1;

	const paths: string[] = [];
	const rest: Token[] = [];
	for (const token of tokens) {
		const found = asPath(token.text, soleToken);
		if (found !== undefined) {
			if (!paths.includes(found)) {
				paths.push(found);
			}
		} else {
			rest.push(token);
		}
	}

	const usage = USAGE_CUES.some(cue => cue.test(trimmed));
	const errorCheck = isError(trimmed);

	const identifiers: string[] = [];
	const pushIdentifier = (value: string) => {
		if (value.length >= 2 && !identifiers.includes(value)) {
			identifiers.push(value);
		}
	};
	const weakAfterDeclaration: string[] = [];
	const contentWords: string[] = [];
	const strongTokens: string[] = [];
	let previousDeclaration = false;
	for (const token of rest) {
		const lower = token.text.toLowerCase();
		const strong = isStrongIdentifier(token.text);
		if (strong) {
			strongTokens.push(token.text);
			for (const part of identifierParts(token.text)) {
				pushIdentifier(part);
			}
		} else if (previousDeclaration && IDENT_WORD.test(token.text) && !STOP_WORDS.has(lower) && !DECLARATION_WORDS.has(lower)) {
			weakAfterDeclaration.push(token.text);
			pushIdentifier(token.text);
		}
		previousDeclaration = DECLARATION_WORDS.has(lower);
		if (!STOP_WORDS.has(lower) && !DECLARATION_WORDS.has(lower)) {
			contentWords.push(token.text);
		}
	}

	// Weak words that stand for the thing being looked up in a usage query ("who calls auth"): only when there are few.
	const usageWeak = contentWords.filter(word => !USAGE_WORDS.has(word.toLowerCase()) && IDENT_WORD.test(word) && !strongTokens.includes(word));
	let cls: QueryClass;
	if (errorCheck.error) {
		cls = 'error';
	} else if (paths.length > 0) {
		cls = 'path';
	} else if (usage && (strongTokens.length > 0 || (usageWeak.length > 0 && usageWeak.length <= 2))) {
		cls = 'usage';
		if (strongTokens.length === 0) {
			for (const word of usageWeak) {
				pushIdentifier(word);
			}
		}
	} else {
		const lookup = rest.filter(token => {
			const lower = token.text.toLowerCase();
			return !STOP_WORDS.has(lower) && !DECLARATION_WORDS.has(lower);
		});
		const onlyIdentifiers = lookup.length > 0
			&& lookup.length <= 4
			&& tokens.length <= 6
			&& lookup.every(token => isStrongIdentifier(token.text) || weakAfterDeclaration.includes(token.text));
		cls = onlyIdentifiers ? 'identifier' : 'concept';
	}

	let phrase: string | undefined;
	if (cls === 'error') {
		phrase = errorCheck.quoted ?? errorPhrase(trimmed);
	} else if (errorCheck.quoted) {
		phrase = errorCheck.quoted;
	}

	const drop = (lower: string): boolean => STOP_WORDS.has(lower)
		|| DECLARATION_WORDS.has(lower)
		|| (cls === 'usage' && USAGE_WORDS.has(lower));
	const keptRest = rest.filter(token => !drop(token.text.toLowerCase())).map(token => token.text);
	const rewritten = [...paths, ...keptRest].join(' ').trim() || trimmed;
	const terms = contentWords
		.filter(word => !(cls === 'usage' && USAGE_WORDS.has(word.toLowerCase())))
		.slice(0, 12);

	return { class: cls, identifiers, paths, ...(phrase ? { phrase } : {}), rewritten, terms };
}

/**
 * Turn the files the user has open or edited into the workspace-relative form `CodeIndexQueryOptions.activePaths`
 * expects. Accepts absolute paths, `file://` URIs and backslash paths. Paths outside the workspace are dropped.
 */
export function normalizeActivePaths(paths: Iterable<string>, workspaceRoot?: string): string[] {
	const root = workspaceRoot ? workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '') : '';
	const out: string[] = [];
	for (const input of paths) {
		let value = input.trim();
		if (!value) {
			continue;
		}
		if (/^file:\/\//i.test(value)) {
			try {
				value = decodeURIComponent(value.replace(/^file:\/\//i, ''));
			} catch {
				value = value.replace(/^file:\/\//i, '');
			}
			value = value.replace(/^\/([A-Za-z]:)/, '$1');
		}
		value = value.replace(/\\/g, '/');
		const isAbsolute = value.startsWith('/') || /^[A-Za-z]:\//.test(value);
		if (isAbsolute) {
			if (!root) {
				continue;
			}
			const same = process.platform === 'win32' ? value.toLowerCase().startsWith(`${root.toLowerCase()}/`) : value.startsWith(`${root}/`);
			if (!same) {
				continue;
			}
			value = value.slice(root.length + 1);
		}
		value = value.replace(/^\.\//, '');
		if (value && !out.includes(value)) {
			out.push(value);
		}
	}
	return out;
}
