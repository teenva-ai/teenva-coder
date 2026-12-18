/**
 * The local (lexical) retrieval engine of the editor.
 *
 * A 1:1 port of the lexical part of `teenvaai-ai-web/backend/tnv/utils/knowledge_engine.py` over the in-memory pack
 * from `pack.ts`: classify -> resolve stack -> hard applicability filter -> lanes (id | trigger | BM25F) ->
 * per-class weighted RRF -> severity prior -> collapse by concern -> confidence gate (push mode) -> related expansion
 * -> token-budgeted compact rendering.
 *
 * There is no local vector / embed lane: dense search runs only on the Teenva backend for signed-in teenva-ai users.
 * Third-party / offline users get the lexical floor (including reviewed doc2query phrasings). Never throws.
 */

import type { KnowledgeRule, KnowledgePhase } from './api.ts';
import { LEVEL_WORD, LEVELS, SEVERITIES, TF_MASK, TF_SHIFT, type GateClass, type KnowledgePack } from './pack.ts';
import { resolveStack, stackToApi, type ResolvedStack, type StackInput } from './stack.ts';
import { classify, estimateTokens, extractIds, globMatch, isChoreIntent, normalizeError, type QueryClass } from './tokenizer.ts';

export type EngineMode = 'push' | 'pull';

function clipDetail(text: string, maxChars: number): string {
	const cleaned = text.trim().replace(/\s+/g, ' ');
	if (cleaned.length <= maxChars) {
		return cleaned;
	}
	return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export interface EngineQueryOptions {
	stack?: StackInput;
	activePaths?: readonly string[];
	phase?: string;
	excludeIds?: Iterable<string>;
	tokenBudget?: number;
	detail?: boolean;
	limit?: number;
	/** Explicit override of the gate (tests, ablations). Default: gated in push mode only. */
	gate?: boolean;
	forceClass?: QueryClass;
	mode?: EngineMode;
	topics?: readonly string[];
	levels?: readonly string[];
}

export interface EngineHit {
	id: string;
	index: number;
	score: number;
	/** id | trigger | bm25 | bm25+trigger | related */
	lane: string;
	rank: number;
	redirectedFrom?: string;
}

export interface Evidence {
	class: string;
	bm25?: number;
	cover?: number;
	trigger?: number;
	margin?: number;
	/** 1 when the query opens with a mechanical operation verb (K5d), else 0. */
	chore?: number;
}

export interface EngineResult {
	hits: EngineHit[];
	text: string;
	tokens: number;
	classification: QueryClass;
	/** True when the confidence gate suppressed an otherwise non-empty result. */
	gated: boolean;
	evidence: Evidence;
	tookMs: number;
	stack: { languages: string[]; frameworks: string[]; domains: string[] };
	mode: EngineMode;
	gate: { passed: boolean; reason: string };
	lanesUsed: string[];
}

export interface DigestResult {
	hits: EngineHit[];
	text: string;
	ruleIds: string[];
	tokens: number;
	tookMs: number;
}

const SEVERITY_ORDER = [0, 1, 2];

/** Binary min-heap of `[key, doc]` ordered like Python tuples `(key, doc)`. */
class PairHeap {
	private readonly keys: number[] = [];
	private readonly docs: number[] = [];

	get size(): number {
		return this.keys.length;
	}

	private less(i: number, j: number): boolean {
		return this.keys[i] < this.keys[j] || (this.keys[i] === this.keys[j] && this.docs[i] < this.docs[j]);
	}

	private swap(i: number, j: number): void {
		[this.keys[i], this.keys[j]] = [this.keys[j], this.keys[i]];
		[this.docs[i], this.docs[j]] = [this.docs[j], this.docs[i]];
	}

	push(key: number, doc: number): void {
		this.keys.push(key);
		this.docs.push(doc);
		let i = this.keys.length - 1;
		while (i > 0) {
			const parent = (i - 1) >> 1;
			if (!this.less(i, parent)) {
				break;
			}
			this.swap(i, parent);
			i = parent;
		}
	}

	/** Compare `(key, doc)` with the minimum: true when it is greater. */
	greaterThanMin(key: number, doc: number): boolean {
		return key > this.keys[0] || (key === this.keys[0] && doc > this.docs[0]);
	}

	pop(): [number, number] {
		const top: [number, number] = [this.keys[0], this.docs[0]];
		const lastKey = this.keys.pop()!;
		const lastDoc = this.docs.pop()!;
		if (this.keys.length) {
			this.keys[0] = lastKey;
			this.docs[0] = lastDoc;
			let i = 0;
			const n = this.keys.length;
			for (;;) {
				const l = 2 * i + 1;
				const r = l + 1;
				let m = i;
				if (l < n && this.less(l, m)) {
					m = l;
				}
				if (r < n && this.less(r, m)) {
					m = r;
				}
				if (m === i) {
					break;
				}
				this.swap(i, m);
				i = m;
			}
		}
		return top;
	}
}

export class KnowledgeEngine {
	readonly pack: KnowledgePack;
	private readonly n: number;
	private readonly weights: readonly number[];
	private readonly k1: number;
	private readonly scores: Float64Array;
	private readonly matched: Float64Array;
	private readonly trig: Float64Array;
	private readonly boosted: Float64Array;
	private readonly fusedScore: Float64Array;
	private readonly stamp: Uint8Array;
	private readonly allowedBuf: Uint8Array;
	private readonly scratch: Uint8Array;
	private readonly digestCache = new Map<string, DigestResult>();
	private readonly globHits = new Map<string, boolean>();

	constructor(pack: KnowledgePack) {
		this.pack = pack;
		this.n = pack.n;
		const w = pack.params.bm25.weights;
		this.weights = ['title', 'triggers', 'queries', 'rule', 'why'].map(f => Number(w[f] ?? 0));
		this.k1 = pack.params.bm25.k1;
		this.scores = new Float64Array(pack.n);
		this.matched = new Float64Array(pack.n);
		this.trig = new Float64Array(pack.n);
		this.boosted = new Float64Array(pack.n);
		this.fusedScore = new Float64Array(pack.n);
		this.stamp = new Uint8Array(pack.n);
		this.allowedBuf = new Uint8Array(pack.n);
		this.scratch = new Uint8Array(pack.n);
	}

	get packHash(): string {
		return this.pack.packHash;
	}

	// -- lookups ----------------------------------------------------------------------------------------------

	known(ruleId: string): boolean {
		const id = ruleId.toUpperCase();
		return this.pack.byId.has(id) || this.pack.redirects.has(id);
	}

	/** Index of an active rule id, following redirects. */
	indexOf(ruleId: string): { index: number; redirectedFrom?: string } | undefined {
		let id = ruleId.trim().toUpperCase();
		let redirectedFrom: string | undefined;
		const to = this.pack.redirects.get(id);
		if (to !== undefined) {
			redirectedFrom = id;
			id = to;
		}
		const index = this.pack.byId.get(id);
		return index === undefined ? undefined : { index, redirectedFrom };
	}

	/** The rule record for an id (redirects followed). `why`, `good`, `bad` and `refs` come from the lazy detail file when present. */
	get(ruleId: string): KnowledgeRule | undefined {
		const found = this.indexOf(ruleId);
		return found ? this.rule(found.index, found.redirectedFrom, true) : undefined;
	}

	rule(i: number, redirectedFrom?: string, withDetail = false): KnowledgeRule {
		const p = this.pack;
		const applies: KnowledgeRule['applies'] = {};
		if (p.scopeLanguages[i].length) {
			applies.languages = [...p.scopeLanguages[i]];
		}
		if (p.scopeFrameworks[i].length) {
			applies.frameworks = [...p.scopeFrameworks[i]];
		}
		if (p.scopeDomains[i].length) {
			applies.domains = [...p.scopeDomains[i]];
		}
		if (p.scopePhases[i].length) {
			applies.phases = [...p.scopePhases[i]] as KnowledgePhase[];
		}
		if (p.scopeGlobs[i].length) {
			applies.globs = [...p.scopeGlobs[i]];
		}
		const topics: string[] = [];
		for (const [topic, list] of p.topics) {
			if (list.includes(i)) {
				topics.push(topic);
			}
		}
		const out: KnowledgeRule = {
			id: p.ids[i],
			title: p.titles[i],
			level: LEVELS[p.level[i]],
			severity: SEVERITIES[p.severity[i]],
			rule: p.texts[i],
			concern: p.concerns[i],
			topics,
			applies,
		};
		const related = [...p.related.curated[i], ...p.related.computed[i]].map(j => p.ids[j]);
		if (related.length) {
			out.related = related;
		}
		if (p.defer[i]) {
			out.deferToProject = true;
		}
		if (redirectedFrom) {
			out.redirectedFrom = redirectedFrom;
		}
		if (withDetail) {
			const d = p.detailOf(p.ids[i]);
			if (d) {
				if (d.why) {
					out.why = d.why;
				}
				if (d.good) {
					out.good = d.good;
				}
				if (d.bad) {
					out.bad = d.bad;
				}
				if (d.refs?.length) {
					out.refs = d.refs.map(ref => {
						const colon = ref.indexOf(':');
						return colon < 0 ? { kind: 'ref', id: ref } : { kind: ref.slice(0, colon), id: ref.slice(colon + 1) };
					});
				}
			}
		}
		return out;
	}

	// -- applicability ----------------------------------------------------------------------------------------

	private globRuleHit(glob: string, paths: readonly string[]): boolean {
		for (const p of paths) {
			const key = `${glob}\u0000${p}`;
			let hit = this.globHits.get(key);
			if (hit === undefined) {
				hit = globMatch(glob, p);
				if (this.globHits.size > 4096) {
					this.globHits.clear();
				}
				this.globHits.set(key, hit);
			}
			if (hit) {
				return true;
			}
		}
		return false;
	}

	/** Intersect `allowed` with the union of facet lists `keys` (plus the `*` list). */
	private restrict(allowed: Uint8Array, facet: Map<string, Int32Array>, values: Iterable<string>): void {
		const u = this.scratch;
		u.fill(0);
		const star = facet.get('*');
		if (star) {
			for (let k = 0; k < star.length; k++) {
				u[star[k]] = 1;
			}
		}
		for (const v of values) {
			const list = facet.get(v);
			if (list) {
				for (let k = 0; k < list.length; k++) {
					u[list[k]] = 1;
				}
			}
		}
		for (let i = 0; i < this.n; i++) {
			allowed[i] &= u[i];
		}
	}

	/** Hard filter (PACK-FORMAT 4.4). Class `error` filters on language only. Returns the shared buffer. */
	private allowedSet(st: ResolvedStack, cls: string, phase: string | undefined, activePaths: readonly string[] | undefined): Uint8Array {
		const allowed = this.allowedBuf;
		if (this.pack.enabled) {
			allowed.set(this.pack.enabled);
		} else {
			allowed.fill(1);
		}
		const f = this.pack.facets;
		if (st.languages.size) {
			this.restrict(allowed, f.languages, st.languages);
		}
		if (cls === 'error') {
			return allowed;
		}
		this.restrict(allowed, f.frameworks, st.frameworks);
		this.restrict(allowed, f.domains, st.domains);
		if (phase) {
			this.restrict(allowed, f.phases, [phase]);
		}
		if (activePaths && activePaths.length) {
			const u = this.scratch;
			u.fill(0);
			for (let k = 0; k < this.pack.noGlob.length; k++) {
				u[this.pack.noGlob[k]] = 1;
			}
			for (const [g, list] of this.pack.globs) {
				if (this.globRuleHit(g, activePaths)) {
					for (let k = 0; k < list.length; k++) {
						u[list[k]] = 1;
					}
				}
			}
			for (let i = 0; i < this.n; i++) {
				allowed[i] &= u[i];
			}
		}
		return allowed;
	}

	// -- lanes ------------------------------------------------------------------------------------------------

	private idf(term: string): number {
		const t = this.pack.term(term);
		return t ? t.idf : this.pack.oovIdf;
	}

	/** BM25F over the unique query terms into the shared score buffers. Returns the touched docs and the total idf mass. */
	private bm25(terms: readonly string[], allowed: Uint8Array): { docs: number[]; total: number } {
		const { scores, matched, stamp } = this;
		scores.fill(0);
		matched.fill(0);
		stamp.fill(0);
		const docsTouched: number[] = [];
		const norm = this.pack.norm;
		const w = this.weights;
		const k1 = this.k1;
		let total = 0.0;
		for (const t of terms) {
			const entry = this.pack.term(t);
			if (!entry) {
				total += this.pack.oovIdf;
				continue;
			}
			const idf = entry.idf;
			total += idf;
			const { docs, packed } = entry;
			for (let k = 0; k < docs.length; k++) {
				const d = docs[k];
				if (!allowed[d]) {
					continue;
				}
				const p = packed[k];
				let tfw = 0.0;
				for (let f = 0; f < 5; f++) {
					const wf = w[f];
					if (wf) {
						const tf = (p >> TF_SHIFT[f]) & TF_MASK[f];
						if (tf) {
							tfw += wf * tf / norm[f][d];
						}
					}
				}
				if (tfw) {
					if (!stamp[d]) {
						stamp[d] = 1;
						docsTouched.push(d);
					}
					scores[d] += idf * tfw / (k1 + tfw);
					matched[d] += idf;
				}
			}
		}
		return { docs: docsTouched, total };
	}

	private scopeFactor(d: number, st: ResolvedStack, boost: number): number {
		if (!boost) {
			return 1.0;
		}
		const p = this.pack;
		let m = 0;
		if (p.scopeLanguages[d].length && p.scopeLanguages[d].some(l => st.languages.has(l))) {
			m++;
		}
		if (p.scopeFrameworks[d].length && p.scopeFrameworks[d].some(l => st.frameworks.has(l))) {
			m++;
		}
		const doms = p.scopeDomains[d];
		if (doms.length && doms.some(l => l !== 'web' && st.domains.has(l))) {
			m++;
		}
		return 1.0 + boost * m;
	}

	/** `ranked` doc ids of a score buffer, boosted, best first, at most `cap`. */
	private rankTop(docs: readonly number[], raw: Float64Array, st: ResolvedStack, boost: number, cap: number): number[] {
		const b = this.boosted;
		const list = docs.slice();
		for (const d of list) {
			b[d] = raw[d] * this.scopeFactor(d, st, boost);
		}
		list.sort((x, y) => (b[y] - b[x]) || (x - y));
		return list.length > cap ? list.slice(0, cap) : list;
	}

	private triggerLane(toks: readonly string[], allowed: Uint8Array): number[] {
		const hits = this.trig;
		hits.fill(0);
		const touched: number[] = [];
		const seen = new Set<string>();
		const n = toks.length;
		const maxN = this.pack.triggerMaxN;
		const stampT = this.stamp;
		stampT.fill(0);
		for (let i = 0; i < n; i++) {
			const upper = Math.min(maxN, n - i);
			let key = '';
			for (let length = 1; length <= upper; length++) {
				key = length === 1 ? toks[i] : `${key} ${toks[i + length - 1]}`;
				if (seen.has(key)) {
					continue;
				}
				const docs = this.pack.triggers.get(key);
				if (!docs || docs.length === 0) {
					continue;
				}
				seen.add(key);
				let mass = 0;
				for (let j = i; j < i + length; j++) {
					mass += this.idf(toks[j]);
				}
				for (let k = 0; k < docs.length; k++) {
					const d = docs[k];
					if (allowed[d]) {
						if (!stampT[d]) {
							stampT[d] = 1;
							touched.push(d);
						}
						hits[d] += mass;
					}
				}
			}
		}
		return touched;
	}

	// -- fusion, collapse, gate -------------------------------------------------------------------------------

	private fuse(cls: string, bm: readonly number[], trigger: readonly number[]): { d: number; s: number; lane: string }[] {
		const p = this.pack.params;
		const k = p.rrf_k[cls] ?? 10;
		const weights = p.lane_weights[cls] ?? {};
		const wBm = weights.bm25 ?? 1.0;
		const wTr = weights.trigger ?? 1.0;
		const fused = this.fusedScore;
		const seen: number[] = [];
		const lane = new Map<number, string>();
		const addLane = (list: readonly number[], w: number, name: string): void => {
			if (w <= 0) {
				return;
			}
			for (let r = 0; r < list.length; r++) {
				const d = list[r];
				if (!lane.has(d)) {
					fused[d] = 0;
					seen.push(d);
					lane.set(d, name);
				} else {
					lane.set(d, `${lane.get(d)}+${name}`);
				}
				fused[d] = fused[d] + w / (k + (r + 1));
			}
		};
		addLane(bm, wBm, 'bm25');
		addLane(trigger, wTr, 'trigger');
		const prior = p.severity_prior;
		const out = seen.map(d => ({ d, s: fused[d] * (1.0 + (prior[SEVERITIES[this.pack.severity[d]]] ?? 0.0)), lane: lane.get(d)! }));
		out.sort((a, b) => (b.s - a.s) || (a.d - b.d));
		return out;
	}

	/**
	 * Best rule of each concern, in fused order, at most `limit`.
	 * When `relative` (push mode), drop ranks after the first whose fused score is below
	 * `params.collapse_rel` of rank 1 so weak secondary hits do not dilute automatic injection.
	 */
	private collapse(
		fused: readonly { d: number; s: number; lane: string }[],
		limit: number,
		relative = false,
	): { ranked: EngineHit[]; seen: Set<number> } {
		const ranked: EngineHit[] = [];
		const seen = new Set<number>();
		let topScore = 0;
		const rel = relative ? Number(this.pack.params.collapse_rel ?? 0) : 0;
		for (const { d, s, lane } of fused) {
			const c = this.pack.concernId[d];
			if (seen.has(c)) {
				continue;
			}
			seen.add(c);
			if (ranked.length > 0 && rel > 0 && topScore > 0 && s < topScore * rel) {
				continue;
			}
			if (ranked.length === 0) {
				topScore = s;
			}
			ranked.push({ id: this.pack.ids[d], index: d, score: s, lane, rank: 0 });
			if (ranked.length >= limit) {
				break;
			}
		}
		return { ranked, seen };
	}

	private gateEval(cls: string, ev: Required<Pick<Evidence, 'bm25' | 'cover' | 'trigger' | 'margin' | 'chore'>>): { passed: boolean; reason: string } {
		const g: GateClass | undefined = this.pack.gate?.[cls];
		if (!g) {
			return { passed: true, reason: 'no-gate' };
		}
		if (ev.trigger >= g.min_trigger) {
			return { passed: true, reason: 'trigger' };
		}
		// K5d: a chore (mechanical operation verb first) must show much stronger lexical evidence than a design question
		const bm = ev.bm25 - (g.chore_penalty ?? 0.0) * ev.chore;
		if (bm >= g.min_score && ev.cover >= g.min_cover) {
			return { passed: true, reason: 'lexical' };
		}
		if (g.min_margin !== undefined && ev.margin >= g.min_margin && bm >= (g.margin_min_score ?? 1e9) && ev.cover >= (g.margin_min_cover ?? 1e9)) {
			return { passed: true, reason: 'margin' };
		}
		return { passed: false, reason: 'low-confidence' };
	}

	// -- query ------------------------------------------------------------------------------------------------

	query(text: string, opts: EngineQueryOptions = {}): EngineResult {
		const t0 = performance.now();
		let res: EngineResult;
		try {
			res = this.run(text, opts);
		} catch {
			res = this.empty('task', resolveStack(this.pack.vocab, undefined, undefined, '', false), { class: 'task' }, false, opts.mode ?? 'push', 'error');
		}
		res.tookMs = performance.now() - t0;
		return res;
	}

	private empty(cls: QueryClass, st: ResolvedStack, evidence: Evidence, gated: boolean, mode: EngineMode, reason = 'no-candidates'): EngineResult {
		return { hits: [], text: '', tokens: 0, classification: cls, gated, evidence, tookMs: 0, stack: stackToApi(st), mode, gate: { passed: false, reason }, lanesUsed: [] };
	}

	private run(text: string, opts: EngineQueryOptions): EngineResult {
		const mode: EngineMode = opts.mode === 'pull' ? 'pull' : 'push';
		const limit = opts.limit || this.pack.params.max_rules || 5;
		const tokenBudget = opts.tokenBudget ?? 400;
		const detail = !!opts.detail;
		const exclude = new Set<string>();
		for (const id of opts.excludeIds ?? []) {
			exclude.add(String(id).toUpperCase());
		}
		const cls: QueryClass = opts.forceClass ?? classify(text, id => this.known(id));
		const st = resolveStack(this.pack.vocab, opts.stack, opts.activePaths, text, true);
		const chore = cls !== 'id' && isChoreIntent(this.pack.tokenizer.words(text), this.pack.vocab.chore) ? 1.0 : 0.0;
		let evidence: Evidence = { class: cls, chore };

		if (cls === 'id') {
			let hits: EngineHit[] = [];
			for (let rid of extractIds(text)) {
				let red: string | undefined;
				const to = this.pack.redirects.get(rid);
				if (to !== undefined) {
					red = rid;
					rid = to;
				}
				const i = this.pack.byId.get(rid);
				if (i !== undefined && !exclude.has(rid) && hits.every(h => h.index !== i)) {
					hits.push({ id: rid, index: i, score: 1.0, lane: 'id', rank: hits.length + 1, redirectedFrom: red });
				}
			}
			hits = hits.slice(0, limit);
			const res = this.assemble(hits, cls, st, evidence, tokenBudget, detail);
			res.mode = mode;
			res.gate = { passed: true, reason: 'id' };
			res.lanesUsed = res.hits.length ? ['id'] : [];
			return res;
		}

		const src = cls === 'error' ? normalizeError(text) : text;
		const toks = this.pack.tokenizer.tokenize(src, cls === 'error');
		const terms = [...new Set(toks)];
		const allowed = this.allowedSet(st, cls, opts.phase, opts.activePaths);
		for (const id of exclude) {
			const i = this.pack.byId.get(id);
			if (i !== undefined) {
				allowed[i] = 0;
			}
		}
		if (opts.topics?.length || opts.levels?.length) {
			this.restrictTopicsLevels(allowed, opts.topics, opts.levels);
		}
		let any = false;
		for (let i = 0; i < this.n; i++) {
			if (allowed[i]) {
				any = true;
				break;
			}
		}
		if (!terms.length || !any) {
			return this.empty(cls, st, evidence, false, mode);
		}

		const cap = this.pack.params.max_candidates;
		const bm = this.bm25(terms, allowed);
		const boost = cls !== 'error' ? (this.pack.params.scope_boost ?? 0.0) : 0.0;
		const bmRanked = this.rankTop(bm.docs, this.scores, st, boost, cap);
		const trigDocs = this.triggerLane(toks, allowed);
		const trigRanked = this.rankTop(trigDocs, this.trig, st, boost, cap);
		const fused = this.fuse(cls, bmRanked, trigRanked);
		const useGate = opts.gate === undefined ? mode === 'push' : opts.gate;
		// relative-score cutoff of ranks 2+ is for push injection only (K3 leftover)
		const { ranked, seen } = fused.length
			? this.collapse(fused, limit, mode === 'push')
			: { ranked: [] as EngineHit[], seen: new Set<number>() };
		if (!ranked.length) {
			return this.empty(cls, st, evidence, false, mode);
		}

		const top = ranked[0].index;
		const b1 = this.scores[top];
		let b2 = 0;
		for (let r = 1; r < ranked.length; r++) {
			b2 = Math.max(b2, this.scores[ranked[r].index]);
		}
		const ev = {
			bm25: b1,
			cover: bm.total ? this.matched[top] / bm.total : 0.0,
			trigger: this.trig[top],
			margin: b1 > 0 ? (b1 - b2) / b1 : 0.0,
			chore,
		};
		evidence = { class: cls, ...ev };
		const verdict = this.gateEval(cls, ev);
		const gateInfo = useGate ? verdict : { passed: true, reason: mode === 'pull' ? 'pull' : 'gate-off' };
		if (useGate && !verdict.passed) {
			return this.empty(cls, st, evidence, true, mode, verdict.reason);
		}

		if (ranked.length < limit && ev.cover >= this.pack.params.related.min_cover) {
			let added = 0;
			const have = new Set(ranked.map(h => h.index));
			const maxAdded = this.pack.params.related.max_added;
			for (const list of [this.pack.related.curated[top], this.pack.related.computed[top]]) {
				for (let k = 0; k < list.length; k++) {
					const d = list[k];
					if (added >= maxAdded || ranked.length >= limit) {
						break;
					}
					if (have.has(d) || exclude.has(this.pack.ids[d]) || !allowed[d] || seen.has(this.pack.concernId[d])) {
						continue;
					}
					seen.add(this.pack.concernId[d]);
					have.add(d);
					ranked.push({ id: this.pack.ids[d], index: d, score: 0.0, lane: 'related', rank: 0 });
					added++;
				}
			}
		}
		ranked.forEach((h, i) => { h.rank = i + 1; });
		const res = this.assemble(ranked, cls, st, evidence, tokenBudget, detail);
		res.mode = mode;
		res.gate = gateInfo;
		const used: string[] = [];
		for (const h of res.hits) {
			for (const part of h.lane.split('+')) {
				if (!used.includes(part)) {
					used.push(part);
				}
			}
		}
		res.lanesUsed = used;
		return res;
	}

	private restrictTopicsLevels(allowed: Uint8Array, topics: readonly string[] | undefined, levels: readonly string[] | undefined): void {
		if (topics?.length) {
			const u = this.scratch;
			u.fill(0);
			for (const t of topics) {
				const list = this.pack.topics.get(t);
				if (list) {
					for (let k = 0; k < list.length; k++) {
						u[list[k]] = 1;
					}
				}
			}
			for (let i = 0; i < this.n; i++) {
				allowed[i] &= u[i];
			}
		}
		if (levels?.length) {
			const wanted = new Set(levels.map(l => LEVELS.indexOf(l as typeof LEVELS[number])));
			for (let i = 0; i < this.n; i++) {
				if (!wanted.has(this.pack.level[i])) {
					allowed[i] = 0;
				}
			}
		}
	}

	// -- rendering --------------------------------------------------------------------------------------------

	renderLine(i: number, style: 'rule' | 'title' = 'rule'): string {
		const p = this.pack;
		const body = style === 'rule' ? p.texts[i] : p.titles[i];
		return `[${p.ids[i]}] ${LEVEL_WORD[LEVELS[p.level[i]]]} (${SEVERITIES[p.severity[i]]}): ${body}`;
	}

	private wantsDetail(i: number): boolean {
		return LEVELS[this.pack.level[i]] === 'must' || SEVERITIES[this.pack.severity[i]] === 'block';
	}

	detailText(i: number): string {
		const out = [this.renderLine(i)];
		const d = this.pack.detailOf(this.pack.ids[i]);
		if (d?.why) {
			out.push(`  why: ${clipDetail(d.why, 220)}`);
		}
		if (d?.good) {
			out.push(`  good: ${clipDetail(d.good, 160)}`);
		}
		if (d?.bad) {
			out.push(`  bad: ${clipDetail(d.bad, 160)}`);
		}
		return out.join('\n');
	}

	/** Fill the budget in rank order (skip a rule that does not fit, keep trying shorter ones), show by severity then rank. */
	private assemble(hits: EngineHit[], cls: QueryClass, st: ResolvedStack, evidence: Evidence, tokenBudget: number, detail: boolean): EngineResult {
		let used = 0;
		const chosen: EngineHit[] = [];
		const lines = new Map<EngineHit, string>();
		for (const h of hits) {
			const isTop = h === hits[0] && detail && this.wantsDetail(h.index);
			const line = isTop ? this.detailText(h.index) : this.renderLine(h.index);
			const cost = estimateTokens(line) + 1;
			if (used + cost > tokenBudget) {
				continue;
			}
			used += cost;
			chosen.push(h);
			lines.set(h, line);
		}
		const shown = chosen.slice().sort((a, b) => (SEVERITY_ORDER[this.pack.severity[a.index]] - SEVERITY_ORDER[this.pack.severity[b.index]]) || (a.rank - b.rank));
		const text = shown.map(h => lines.get(h)!).join('\n');
		return {
			hits: chosen, text, tokens: estimateTokens(text), classification: cls, gated: false, evidence, tookMs: 0,
			stack: stackToApi(st), mode: 'push', gate: { passed: chosen.length > 0, reason: 'none' }, lanesUsed: [],
		};
	}

	// -- digest -----------------------------------------------------------------------------------------------

	/**
	 * The ordered top rules for a stack (the prompt digest): candidates from the precomputed pools, hard filter at phase
	 * `implement`, greedy by precomputed priority with a diversity penalty per concern area, one rule per concern.
	 * Results are cached per (stack, budget, style).
	 */
	digest(stack: StackInput, budgetTokens = 700, activePaths?: readonly string[], style: 'rule' | 'title' = 'title'): DigestResult {
		const t0 = performance.now();
		const st = resolveStack(this.pack.vocab, stack, activePaths, '', false);
		const key = `${[...st.languages].sort().join(',')}|${[...st.frameworks].sort().join(',')}|${[...st.domains].sort().join(',')}|${budgetTokens}|${style}|${(activePaths ?? []).join(',')}`;
		const cached = this.digestCache.get(key);
		if (cached) {
			return { ...cached, tookMs: performance.now() - t0 };
		}
		const p = this.pack;
		const pools = ['*', ...[...st.languages].sort(), ...[...st.frameworks].sort(), ...[...st.domains].sort()];
		const cand = new Map<number, number>();
		for (const k of pools) {
			const list = p.digestPools.get(k);
			if (list) {
				for (let i = 0; i < list.length; i++) {
					cand.set(list[i], p.digestPrio[list[i]]);
				}
			}
		}
		const allowed = this.allowedSet(st, 'task', 'implement', activePaths);
		const dp = p.params.digest;
		const areaCount = new Map<string, number>();
		const rootCount = new Map<string, number>();
		const picked: number[] = [];
		let used = 0;
		const concerns = new Set<number>();
		const heap = new PairHeap();
		for (const [d, prio] of cand) {
			if (allowed[d]) {
				heap.push(-prio, d);
			}
		}
		const parts = (d: number): [string, string] => {
			const segs = p.concerns[d].split('.');
			return [segs.slice(0, 2).join('.'), segs[0]];
		};
		const effective = (d: number): number => {
			const [area, root] = parts(d);
			return cand.get(d)! - dp.area_penalty * (areaCount.get(area) ?? 0) - dp.root_penalty * (rootCount.get(root) ?? 0);
		};
		while (heap.size) {
			const [, d] = heap.pop();
			const eff = effective(d);
			if (heap.size && heap.greaterThanMin(-eff, d)) {
				heap.push(-eff, d);
				continue;
			}
			if (concerns.has(p.concernId[d])) {
				continue;
			}
			const cost = estimateTokens(this.renderLine(d, style)) + 1;
			if (used + cost > budgetTokens) {
				continue;
			}
			used += cost;
			concerns.add(p.concernId[d]);
			const [area, root] = parts(d);
			areaCount.set(area, (areaCount.get(area) ?? 0) + 1);
			rootCount.set(root, (rootCount.get(root) ?? 0) + 1);
			picked.push(d);
		}
		const text = picked.map(d => this.renderLine(d, style)).join('\n');
		const hits: EngineHit[] = picked.map((d, i) => ({ id: p.ids[d], index: d, score: cand.get(d)!, lane: 'digest', rank: i + 1 }));
		const res: DigestResult = { hits, text, ruleIds: picked.map(d => p.ids[d]), tokens: estimateTokens(text), tookMs: performance.now() - t0 };
		if (this.digestCache.size > 64) {
			this.digestCache.clear();
		}
		this.digestCache.set(key, res);
		return res;
	}

	// -- file and finish helpers ------------------------------------------------------------------------------

	/** Rules whose `applies.globs` match `filePath` (glob scoped, then stack scoped), best priority first, one per concern. */
	rulesForFile(filePath: string, stack: StackInput, exclude: ReadonlySet<string>, max: number, budgetTokens: number): number[] {
		const st = resolveStack(this.pack.vocab, stack, [filePath], '', false);
		const allowed = this.allowedSet(st, 'task', undefined, [filePath]);
		const p = this.pack;
		// Rules with a glob attach by glob. Rules scoped only by language (no glob) attach when the FILE is in one of
		// their languages (the project stack alone is not enough: a Python rule must not follow a .ts file).
		const fileLanguages = resolveStack(this.pack.vocab, undefined, [filePath], '', false).languages;
		const cand: number[] = [];
		for (let i = 0; i < this.n; i++) {
			if (!allowed[i] || exclude.has(p.ids[i])) {
				continue;
			}
			if (p.hasGlob[i] || (p.scopeLanguages[i].length > 0 && p.scopeLanguages[i].some(l => fileLanguages.has(l)))) {
				cand.push(i);
			}
		}
		cand.sort((a, b) => (this.fileScore(b, st) - this.fileScore(a, st)) || (a - b));
		const out: number[] = [];
		const concerns = new Set<number>();
		let used = 0;
		for (const d of cand) {
			if (out.length >= max) {
				break;
			}
			if (concerns.has(p.concernId[d])) {
				continue;
			}
			const cost = estimateTokens(this.renderLine(d)) + 1;
			if (used + cost > budgetTokens) {
				continue;
			}
			used += cost;
			concerns.add(p.concernId[d]);
			out.push(d);
		}
		return out;
	}

	private fileScore(d: number, st: ResolvedStack): number {
		const p = this.pack;
		const scoped = (p.scopeLanguages[d].some(l => st.languages.has(l)) ? 1 : 0) + (p.scopeFrameworks[d].some(l => st.frameworks.has(l)) ? 1 : 0);
		return p.digestPrio[d] + 10 * scoped;
	}

	/** `must` rules that apply to the changed files (see `KnowledgeService.mustRulesFor`). */
	mustRules(changedFiles: readonly string[], stack: StackInput, max: number): number[] {
		const st = resolveStack(this.pack.vocab, stack, changedFiles, '', false);
		const p = this.pack;
		const allowed = new Uint8Array(this.allowedSet(st, 'task', undefined, undefined));
		const phases = p.facets.phases;
		const phaseOk = new Uint8Array(this.n);
		for (const key of ['*', 'review', 'implement']) {
			for (const i of phases.get(key) ?? []) {
				phaseOk[i] = 1;
			}
		}
		const files = changedFiles.map(f => f);
		const cand: number[] = [];
		for (let i = 0; i < this.n; i++) {
			if (!allowed[i] || !phaseOk[i] || p.level[i] !== 0) {
				continue;
			}
			const scoped = p.scopeLanguages[i].length + p.scopeFrameworks[i].length + p.scopeDomains[i].length > 0;
			let ok = p.severity[i] === 0 || scoped;
			if (p.hasGlob[i]) {
				ok = p.scopeGlobs[i].some(g => this.globRuleHit(g, files));
			}
			if (ok) {
				cand.push(i);
			}
		}
		cand.sort((a, b) => (p.severity[a] - p.severity[b]) || (p.digestPrio[b] - p.digestPrio[a]) || (a - b));
		const out: number[] = [];
		const concerns = new Set<number>();
		for (const d of cand) {
			if (out.length >= max) {
				break;
			}
			if (!concerns.has(p.concernId[d])) {
				concerns.add(p.concernId[d]);
				out.push(d);
			}
		}
		return out;
	}
}
