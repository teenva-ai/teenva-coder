/**
 * Loader of the compiled knowledge pack (PACK-FORMAT.md, "Editor pack").
 *
 * `loadPack(raw)` takes the parsed JSON of either layout (the editor layout of the bundled `pack.json`, or the FULL pack a
 * server sends, which is converted first), validates its shape, and builds the in-memory index ONCE: typed arrays,
 * Maps, lazily decoded postings. It never throws: a pack that is invalid, too new (`format` larger than supported) or
 * incomplete gives `{ problems }` and no pack (`hasPack()` false; v1 cards retired). Unknown keys are ignored.
 *
 * The long fields (`why`, `good`, `bad`, `refs`) are not in the core pack; they come from `pack-detail.json` through a
 * lazy `detail()` accessor.
 */

import { isEditorPack, isFullPack, POSTINGS_ALPHABET, SUPPORTED_PACK_FORMAT, toEditorLayout } from './editor-layout.ts';
import { PHRASES, STOPWORDS, TRIGGER_MAX_N, Tokenizer } from './tokenizer.ts';

type Json = Record<string, any>;

export const LEVELS = ['must', 'should', 'may'] as const;
export const SEVERITIES = ['block', 'warn', 'hint'] as const;
export const LEVEL_WORD = { must: 'MUST', should: 'SHOULD', may: 'MAY' } as const;
export const FIELDS = ['title', 'triggers', 'queries', 'rule', 'why'] as const;
export const TF_SHIFT = [0, 2, 4, 7, 10] as const;
export const TF_MASK = [3, 3, 7, 7, 3] as const;

export interface RuleDetail {
	why?: string;
	good?: string;
	bad?: string;
	refs?: string[];
}

export interface BM25Params { k1: number; b: number; weights: Record<string, number> }

export interface PackParams {
	bm25: BM25Params;
	scope_boost: number;
	max_candidates: number;
	max_rules: number;
	rrf_k: Record<string, number>;
	lane_weights: Record<string, Record<string, number>>;
	severity_prior: Record<string, number>;
	related: { min_cover: number; max_added: number };
	/** Push only: drop collapsed ranks 2+ below this share of rank-1 fused score (0 disables). */
	collapse_rel?: number;
	digest: {
		sev: Record<string, number>;
		lvl: Record<string, number>;
		scoped_bonus: number;
		area_penalty: number;
		root_penalty: number;
		pool: number;
		decision_boost?: number;
		decision_concern_prefixes?: readonly string[];
	};
	[key: string]: unknown;
}

export const DEFAULT_PARAMS: PackParams = {
	bm25: { k1: 2.0, b: 0.75, weights: { title: 1.5, triggers: 5.0, queries: 3.0, rule: 0.5, why: 0.25 } },
	scope_boost: 0.2,
	max_candidates: 30,
	max_rules: 5,
	rrf_k: { error: 5, smell: 5, task: 5, concept: 5 },
	lane_weights: {
		error: { trigger: 0.75, bm25: 1.0 }, smell: { trigger: 0.6, bm25: 1.0 },
		task: { trigger: 0.5, bm25: 1.0 }, concept: { trigger: 0.4, bm25: 1.0 },
	},
	severity_prior: { block: 0.008, warn: 0.003, hint: 0.0 },
	related: { min_cover: 0.7, max_added: 2 },
	collapse_rel: 0.55,
	digest: {
		sev: { block: 100, warn: 60, hint: 20 },
		lvl: { must: 20, should: 10, may: 0 },
		scoped_bonus: 15,
		area_penalty: 25,
		root_penalty: 5,
		pool: 60,
		decision_boost: 35,
		decision_concern_prefixes: [
			'testing.agent.',
			'debugging.method.verify',
			'debugging.regression.',
			'api.idempotency.',
			'security.secrets.',
			'clean-code.errors.no-silent',
		],
	},
};

export interface GateClass {
	min_trigger: number;
	min_score: number;
	min_cover: number;
	min_margin?: number;
	margin_min_score?: number;
	margin_min_cover?: number;
	/** Subtracted from the BM25 evidence of a query with chore intent (K5d); absent = 0. */
	chore_penalty?: number;
}

export interface CompiledVocab {
	languages: ReadonlySet<string>;
	frameworks: ReadonlySet<string>;
	domains: ReadonlySet<string>;
	aliases: { languages: ReadonlyMap<string, string>; frameworks: ReadonlyMap<string, string>; domains: ReadonlyMap<string, string> };
	implies: ReadonlyMap<string, { languages: readonly string[]; frameworks: readonly string[]; domains: readonly string[] }>;
	extensions: ReadonlyMap<string, { languages: readonly string[]; web: boolean }>;
	mentions: ReadonlyMap<string, readonly [string, string]>;
	mentionAliases: readonly (readonly [string, string])[];
	webPolicy: { domain: string; languages: readonly string[] };
	phases: readonly string[];
	/** glob -> category (`frontend-source`, `test-files`, ...), informative. */
	globs: ReadonlyMap<string, string>;
	/** Chore intent (K5d): leading filler words and the mechanical operation verbs. Both empty for a pack without the block. */
	chore: { fillers: ReadonlySet<string>; verbs: ReadonlySet<string> };
	raw: Json;
}

export interface TermEntry { idf: number; docs: Int32Array; packed: Uint16Array }

export interface KnowledgePack {
	readonly packHash: string;
	readonly packVersion: string;
	readonly n: number;
	readonly ids: readonly string[];
	readonly titles: readonly string[];
	readonly texts: readonly string[];
	readonly concerns: readonly string[];
	/** Index of each rule's concern in `concernNames`. */
	readonly concernId: Int32Array;
	readonly concernNames: readonly string[];
	/** 0 must, 1 should, 2 may. */
	readonly level: Uint8Array;
	/** 0 block, 1 warn, 2 hint. */
	readonly severity: Uint8Array;
	readonly defer: Uint8Array;
	readonly byId: ReadonlyMap<string, number>;
	readonly redirects: ReadonlyMap<string, string>;
	readonly tokenizer: Tokenizer;
	readonly triggerMaxN: number;
	readonly vocab: CompiledVocab;
	readonly params: PackParams;
	readonly gate: Readonly<Record<string, GateClass>> | undefined;
	readonly facets: { languages: Map<string, Int32Array>; frameworks: Map<string, Int32Array>; domains: Map<string, Int32Array>; phases: Map<string, Int32Array> };
	readonly topics: ReadonlyMap<string, Int32Array>;
	readonly globs: readonly (readonly [string, Int32Array])[];
	readonly noGlob: Int32Array;
	readonly hasGlob: Uint8Array;
	readonly triggers: ReadonlyMap<string, Int32Array>;
	readonly fieldLen: readonly Int32Array[];
	readonly norm: readonly Float64Array[];
	/** Average field length of the base pack (layers keep it, so the BM25 norm of an added rule is comparable). */
	readonly avgLen: readonly number[];
	/** 1 = the rule may be returned; undefined when every rule is enabled. Layers clear the bit of a disabled or replaced rule. */
	readonly enabled: Uint8Array | undefined;
	/** Where each rule came from: 0 built-in or server pack, 2 user layer, 3 project layer. */
	readonly layerOf: Uint8Array;
	readonly oovIdf: number;
	readonly related: { curated: readonly Int32Array[]; computed: readonly Int32Array[] };
	readonly digestPrio: Int32Array;
	readonly digestPools: ReadonlyMap<string, Int32Array>;
	/** Explicit scope of each rule: languages, frameworks, domains (all as stored, including `web`). */
	readonly scopeLanguages: readonly (readonly string[])[];
	readonly scopeFrameworks: readonly (readonly string[])[];
	readonly scopeDomains: readonly (readonly string[])[];
	readonly scopePhases: readonly (readonly string[])[];
	readonly scopeGlobs: readonly (readonly string[])[];
	readonly detectors: unknown;
	/** Decode (and cache) the postings of one term. */
	term(term: string): TermEntry | undefined;
	hasTerm(term: string): boolean;
	termCount(): number;
	/** Why/good/bad/refs of a rule, or undefined when the detail file is not available. */
	detailOf(id: string): RuleDetail | undefined;
	/** Install the lazy detail source: a parsed `pack-detail.json`, or a function returning one. */
	setDetail(source: unknown | (() => unknown)): void;
	hasDetail(): boolean;
}

export interface LoadResult {
	pack?: KnowledgePack;
	problems: string[];
}

class PackError extends Error { }

function fail(message: string): never {
	throw new PackError(message);
}

function isObj(value: unknown): value is Json {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function strArray(value: unknown, what: string, length?: number): string[] {
	if (!Array.isArray(value) || (length !== undefined && value.length !== length) || value.some(x => typeof x !== 'string')) {
		fail(`${what} must be an array of ${length ?? 'n'} strings`);
	}
	return value as string[];
}

function intArray(value: unknown, what: string, bound: number): Int32Array {
	if (!Array.isArray(value)) {
		fail(`${what} must be an array`);
	}
	const out = new Int32Array(value.length);
	for (let i = 0; i < value.length; i++) {
		const v = value[i];
		if (!Number.isInteger(v) || v < 0 || v >= bound) {
			fail(`${what}[${i}] is not a rule index`);
		}
		out[i] = v;
	}
	return out;
}

function facetMap(value: unknown, what: string, bound: number): Map<string, Int32Array> {
	if (!isObj(value)) {
		fail(`${what} must be an object`);
	}
	const out = new Map<string, Int32Array>();
	for (const [key, list] of Object.entries(value)) {
		out.set(key, intArray(list, `${what}.${key}`, bound));
	}
	return out;
}

function numberOr(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function compileVocab(raw: unknown): CompiledVocab {
	const v: Json = isObj(raw) ? raw : {};
	const strs = (x: unknown): string[] => Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [];
	const alias = (x: unknown): Map<string, string> => new Map(isObj(x) ? Object.entries(x).filter(([, to]) => typeof to === 'string') as [string, string][] : []);
	const aliases: Json = isObj(v.aliases) ? v.aliases : {};
	const implies = new Map<string, { languages: string[]; frameworks: string[]; domains: string[] }>();
	if (isObj(v.implies)) {
		for (const [key, value] of Object.entries(v.implies)) {
			const o: Json = isObj(value) ? value : {};
			implies.set(key, { languages: strs(o.languages), frameworks: strs(o.frameworks), domains: strs(o.domains) });
		}
	}
	const extensions = new Map<string, { languages: string[]; web: boolean }>();
	if (isObj(v.extensions)) {
		for (const [key, value] of Object.entries(v.extensions)) {
			const o: Json = isObj(value) ? value : {};
			extensions.set(key, { languages: strs(o.languages), web: !!o.web });
		}
	}
	const mentions = new Map<string, readonly [string, string]>();
	if (isObj(v.mentions)) {
		for (const [key, value] of Object.entries(v.mentions)) {
			if (Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string') {
				mentions.set(key, [value[0], value[1]]);
			}
		}
	}
	const policy: Json = isObj(v.web_policy) ? v.web_policy : {};
	return {
		languages: new Set(strs(v.languages)),
		frameworks: new Set(strs(v.frameworks)),
		domains: new Set(strs(v.domains)),
		aliases: { languages: alias(aliases.languages), frameworks: alias(aliases.frameworks), domains: alias(aliases.domains) },
		implies,
		extensions,
		mentions,
		mentionAliases: isObj(v.mention_aliases) ? Object.entries(v.mention_aliases).filter(([, to]) => typeof to === 'string') as [string, string][] : [],
		webPolicy: { domain: typeof policy.domain === 'string' ? policy.domain : 'web', languages: strs(policy.languages) },
		phases: strs(v.phases),
		globs: alias(v.globs),
		chore: { fillers: new Set(strs(isObj(v.chore) ? v.chore.fillers : undefined)), verbs: new Set(strs(isObj(v.chore) ? v.chore.verbs : undefined)) },
		raw: v,
	};
}

const CHAR_VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < POSTINGS_ALPHABET.length; i++) {
	CHAR_VALUE[POSTINGS_ALPHABET.charCodeAt(i)] = i;
}

function decodeVarints(code: string): number[] {
	const out: number[] = [];
	let i = 0;
	while (i < code.length) {
		let shift = 1;
		let value = 0;
		for (;;) {
			const v = CHAR_VALUE[code.charCodeAt(i++)];
			if (!(v >= 0)) {
				throw new PackError('bad varint string');
			}
			value += (v & 31) * shift;
			shift *= 32;
			if (!(v & 32)) {
				break;
			}
		}
		out.push(value);
	}
	return out;
}

function decodeTerm(code: string): TermEntry {
	let i = 0;
	const varint = (): number => {
		let shift = 1;
		let value = 0;
		for (;;) {
			const v = CHAR_VALUE[code.charCodeAt(i++)];
			if (!(v >= 0)) {
				throw new PackError('bad postings');
			}
			value += (v & 31) * shift;
			shift *= 32;
			if (!(v & 32)) {
				return value;
			}
		}
	};
	const idf = varint() / 1000;
	// each entry is at least 3 characters
	const cap = Math.ceil((code.length - i) / 3);
	const docs = new Int32Array(cap);
	const packed = new Uint16Array(cap);
	let count = 0;
	let doc = 0;
	while (i < code.length) {
		doc += varint();
		packed[count] = CHAR_VALUE[code.charCodeAt(i)] | (CHAR_VALUE[code.charCodeAt(i + 1)] << 6);
		i += 2;
		docs[count++] = doc;
	}
	return { idf, docs: docs.subarray(0, count), packed: packed.subarray(0, count) };
}

function buildPack(core: Json): KnowledgePack {
	if (typeof core.format !== 'number' || !Number.isInteger(core.format)) {
		fail('format is missing');
	}
	if (core.format > SUPPORTED_PACK_FORMAT) {
		fail(`pack format ${core.format} is newer than this editor supports (${SUPPORTED_PACK_FORMAT})`);
	}
	if (typeof core.pack_hash !== 'string' || !core.pack_hash) {
		fail('pack_hash is missing');
	}
	const ids = strArray(core.ids, 'ids');
	const n = ids.length;
	if (n === 0) {
		fail('pack has no rules');
	}
	const titles = strArray(core.titles, 'titles', n);
	const texts = strArray(core.texts, 'texts', n);
	const concernsRaw: Json = isObj(core.concerns) ? core.concerns : fail('concerns must be an object');
	const concernPrefixes = strArray(concernsRaw.prefixes, 'concerns.prefixes');
	const concernItems = strArray(concernsRaw.items, 'concerns.items', n);
	const concerns = concernItems.map(item => {
		const dot = item.indexOf('.');
		const prefix = concernPrefixes[Number(item.slice(0, dot))];
		if (dot < 0 || prefix === undefined) {
			fail('bad concern entry');
		}
		const rest = item.slice(dot + 1);
		return rest ? `${prefix}.${rest}` : prefix;
	});
	if (typeof core.level !== 'string' || core.level.length !== n || typeof core.severity !== 'string' || core.severity.length !== n) {
		fail('level and severity must be strings with one code per rule');
	}
	const level = new Uint8Array(n);
	const severity = new Uint8Array(n);
	for (let i = 0; i < n; i++) {
		const l = 'msy'.indexOf(core.level[i]);
		const s = 'bwh'.indexOf(core.severity[i]);
		if (l < 0 || s < 0) {
			fail(`rule ${ids[i]} has an unknown level or severity code`);
		}
		level[i] = l;
		severity[i] = s;
	}
	const byId = new Map<string, number>();
	for (let i = 0; i < n; i++) {
		if (byId.has(ids[i])) {
			fail(`duplicate rule id ${ids[i]}`);
		}
		byId.set(ids[i], i);
	}
	const concernNames: string[] = [];
	const concernIndex = new Map<string, number>();
	const concernId = new Int32Array(n);
	for (let i = 0; i < n; i++) {
		let c = concernIndex.get(concerns[i]);
		if (c === undefined) {
			c = concernNames.length;
			concernNames.push(concerns[i]);
			concernIndex.set(concerns[i], c);
		}
		concernId[i] = c;
	}
	const defer = new Uint8Array(n);
	for (const i of intArray(core.defer ?? [], 'defer', n)) {
		defer[i] = 1;
	}
	const redirects = new Map<string, string>();
	if (isObj(core.redirects)) {
		for (const [from, to] of Object.entries(core.redirects)) {
			if (typeof to === 'string' && byId.has(to)) {
				redirects.set(from, to);
			}
		}
	}
	const tk: Json = isObj(core.tokenizer) ? core.tokenizer : {};
	const stop = Array.isArray(tk.stopwords) ? tk.stopwords.filter((s: unknown): s is string => typeof s === 'string') : STOPWORDS;
	const phrases = Array.isArray(tk.phrases)
		? tk.phrases.filter((p: unknown): p is [string, string] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string')
		: PHRASES;
	const params: PackParams = isObj(core.params) && isObj(core.params.bm25) ? core.params as PackParams : DEFAULT_PARAMS;

	const facetsRaw: Json = isObj(core.facets) ? core.facets : fail('facets are missing');
	const facets = {
		languages: facetMap(facetsRaw.languages, 'facets.languages', n),
		frameworks: facetMap(facetsRaw.frameworks, 'facets.frameworks', n),
		domains: facetMap(facetsRaw.domains, 'facets.domains', n),
		phases: facetMap(facetsRaw.phases, 'facets.phases', n),
	};
	const topics = facetMap(core.topics ?? {}, 'topics', n);
	const globsRaw: Json = isObj(core.globs) ? core.globs : fail('globs are missing');
	const globs: [string, Int32Array][] = Object.entries(globsRaw).map(([g, list]) => [g, intArray(list, `globs.${g}`, n)]);
	const noGlob = intArray(core.noGlob, 'noGlob', n);
	const hasGlob = new Uint8Array(n);
	for (const [, list] of globs) {
		for (const i of list) {
			hasGlob[i] = 1;
		}
	}

	const scopeOf = (map: Map<string, Int32Array>): string[][] => {
		const out: string[][] = Array.from({ length: n }, () => []);
		for (const [key, list] of map) {
			if (key !== '*') {
				for (const i of list) {
					out[i].push(key);
				}
			}
		}
		return out;
	};
	const scopeGlobs: string[][] = Array.from({ length: n }, () => []);
	for (const [g, list] of globs) {
		for (const i of list) {
			scopeGlobs[i].push(g);
		}
	}

	if (typeof core.triggers !== 'string') {
		fail('triggers must be a string');
	}
	const triggers = new Map<string, Int32Array>();
	if (core.triggers) {
		for (const entry of (core.triggers as string).split(';')) {
			const bar = entry.lastIndexOf('|');
			if (bar < 0) {
				fail('bad trigger entry');
			}
			const list = entry.slice(bar + 1).split(',').map(Number);
			if (list.some(v => !Number.isInteger(v) || v < 0 || v >= n)) {
				fail('bad trigger rule index');
			}
			triggers.set(entry.slice(0, bar), Int32Array.from(list));
		}
	}

	const index: Json = isObj(core.index) ? core.index : fail('index is missing');
	if (!Array.isArray(index.len) || index.len.length !== 5 || index.len.some((a: unknown) => typeof a !== 'string')) {
		fail('index.len must hold five strings, one value per rule');
	}
	if (typeof index.postings !== 'string' || !Number.isFinite(index.oov_idf)) {
		fail('index.postings or index.oov_idf is missing');
	}
	const fieldLen = (index.len as string[]).map(code => {
		const values = decodeVarints(code);
		if (values.length !== n) {
			fail('index.len must hold one value per rule');
		}
		return Int32Array.from(values);
	});
	const b = numberOr(params.bm25.b, 0.75);
	const norm: Float64Array[] = [];
	const avgLen: number[] = [];
	for (let f = 0; f < 5; f++) {
		let sum = 0;
		for (let i = 0; i < n; i++) {
			sum += fieldLen[f][i];
		}
		const avg = (sum / n) || 1.0;
		avgLen.push(avg);
		const arr = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			arr[i] = 1.0 - b + b * (fieldLen[f][i] / avg);
		}
		norm.push(arr);
	}
	const postingsRaw = new Map<string, string>();
	const parts = (index.postings as string).split(' ');
	for (let i = 0; i + 1 < parts.length; i += 2) {
		postingsRaw.set(parts[i], parts[i + 1]);
	}
	const decoded = new Map<string, TermEntry>();

	const rel: Json = isObj(core.related) ? core.related : {};
	const relList = (value: unknown, what: string): Int32Array[] => {
		if (!Array.isArray(value) || value.length !== n) {
			fail(`${what} must hold one list per rule`);
		}
		return value.map((list, i) => intArray(list, `${what}[${i}]`, n));
	};
	const digest: Json = isObj(core.digest) ? core.digest : fail('digest is missing');
	if (!Array.isArray(digest.prio) || digest.prio.length !== n || !isObj(digest.pools)) {
		fail('digest must hold prio (one per rule) and pools');
	}
	const digestPools = new Map<string, Int32Array>();
	for (const [key, list] of Object.entries(digest.pools)) {
		digestPools.set(key, intArray(list, `digest.pools.${key}`, n));
	}
	let gate: Record<string, GateClass> | undefined;
	if (isObj(core.gate)) {
		gate = {};
		for (const [cls, g] of Object.entries(core.gate)) {
			if (isObj(g) && Number.isFinite(g.min_trigger) && Number.isFinite(g.min_score) && Number.isFinite(g.min_cover)) {
				gate[cls] = g as unknown as GateClass;
			}
		}
	}

	let detailSource: unknown;
	let detailMap: Map<string, RuleDetail> | undefined;
	let detailTried = false;
	// a closure must not capture `core`: it would keep the whole parsed JSON alive for the life of the pack
	const declaredHash: string = core.pack_hash;
	const resolveDetail = (): Map<string, RuleDetail> | undefined => {
		if (detailMap || detailTried || detailSource === undefined) {
			return detailMap;
		}
		detailTried = true;
		try {
			const value = typeof detailSource === 'function' ? (detailSource as () => unknown)() : detailSource;
			if (isObj(value) && isObj(value.rules) && (value.pack_hash === undefined || value.pack_hash === declaredHash)) {
				detailMap = new Map(Object.entries(value.rules as Record<string, RuleDetail>));
			}
		} catch {
			detailMap = undefined;
		}
		return detailMap;
	};

	return {
		packHash: core.pack_hash,
		packVersion: typeof core.pack_version === 'string' ? core.pack_version : '0.0.0',
		n, ids, titles, texts, concerns, concernId, concernNames, level, severity, defer, byId, redirects,
		tokenizer: new Tokenizer(stop, phrases),
		triggerMaxN: numberOr(tk.trigger_max_n, TRIGGER_MAX_N),
		vocab: compileVocab(core.vocab),
		params,
		gate,
		facets,
		topics,
		globs,
		noGlob,
		hasGlob,
		triggers,
		fieldLen,
		norm,
		avgLen,
		enabled: undefined,
		layerOf: new Uint8Array(n),
		oovIdf: index.oov_idf / 1000,
		related: { curated: relList(rel.curated, 'related.curated'), computed: relList(rel.computed, 'related.computed') },
		digestPrio: Int32Array.from(digest.prio as number[]),
		digestPools,
		scopeLanguages: scopeOf(facets.languages),
		scopeFrameworks: scopeOf(facets.frameworks),
		scopeDomains: scopeOf(facets.domains),
		scopePhases: scopeOf(facets.phases),
		scopeGlobs,
		detectors: core.detectors,
		term(term: string): TermEntry | undefined {
			const got = decoded.get(term);
			if (got) {
				return got;
			}
			const raw = postingsRaw.get(term);
			if (raw === undefined) {
				return undefined;
			}
			const entry = decodeTerm(raw);
			decoded.set(term, entry);
			return entry;
		},
		hasTerm: (term: string) => postingsRaw.has(term),
		termCount: () => postingsRaw.size,
		detailOf: (id: string) => resolveDetail()?.get(id),
		setDetail(source: unknown | (() => unknown)): void {
			detailSource = source;
			detailMap = undefined;
			detailTried = false;
		},
		hasDetail: () => resolveDetail() !== undefined,
	};
}

/** Load a parsed pack (either layout). Never throws. */
export function loadPack(raw: unknown): LoadResult {
	try {
		let core: unknown = raw;
		if (isFullPack(raw)) {
			core = toEditorLayout(raw as Json).core;
		} else if (!isEditorPack(raw)) {
			return { problems: ['not a knowledge pack (no editor layout, no full layout)'] };
		}
		return { pack: buildPack(core as Json), problems: [] };
	} catch (error) {
		return { problems: [`knowledge pack rejected: ${error instanceof Error ? error.message : String(error)}`] };
	}
}

/** Parse JSON text and load it. Never throws. */
export function loadPackText(text: string): LoadResult {
	try {
		return loadPack(JSON.parse(text));
	} catch (error) {
		return { problems: [`knowledge pack is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
	}
}
