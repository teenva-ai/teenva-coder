/**
 * Knowledge layers: built-in (or server) pack < user (`~/.teenva/knowledge/*`) < project (`<workspace>/.teenva/knowledge/*`).
 *
 * A layer file holds rules in the same schema as the pack source (a validated subset), plus `disable: [ids]` and
 * `override: { ID: { level, severity, defer_to_project } }`. Accepted shapes of a file:
 *   - a JSON array of rules,
 *   - an object `{ rules?: [...], disable?: [...], override?: {...} }` (JSON, or YAML when the host passes a YAML parser).
 * The agent core does not bundle a YAML parser: the host (the extension, which already ships `yaml`) injects `yaml`.
 *
 * `parseLayerSources` validates and never throws (a bad file or rule is reported in `problems` and skipped).
 * `applyLayers(base, parsed)` returns a NEW pack: the base arrays extended with the added rules (indexed, tokenised and
 * scored by the same engine, with the base pack's idf and average lengths so scores stay comparable and the gate keeps
 * its meaning), disabled rules masked, overridden levels and severities patched. The base pack is not modified.
 */

import type { KnowledgeLayer } from './api.ts';
import { LEVELS, SEVERITIES, type KnowledgePack, type PackParams, type RuleDetail, type TermEntry } from './pack.ts';
import { ascii_lower } from './tokenizer.ts';

export interface LayerSource {
	layer: 'user' | 'project';
	/** Display name (relative or `~/` path), used in problems. */
	file: string;
	text: string;
	/** Set by the host when it could not read the file; reported as a problem and the file is skipped. */
	problem?: string;
}

export interface LayerRule {
	id: string;
	title: string;
	rule: string;
	level: 'must' | 'should' | 'may';
	severity: 'block' | 'warn' | 'hint';
	concern: string;
	topics: string[];
	applies: { languages: string[]; frameworks: string[]; domains: string[]; phases: string[]; globs: string[] };
	triggers: string[];
	queries: string[];
	related: string[];
	why?: string;
	good?: string;
	bad?: string;
	refs: string[];
	defer: boolean;
	layer: 'user' | 'project';
	file: string;
}

export interface LayerOverride {
	id: string;
	layer: 'user' | 'project';
	file: string;
	level?: 'must' | 'should' | 'may';
	severity?: 'block' | 'warn' | 'hint';
	defer?: boolean;
}

export interface ParsedLayers {
	rules: LayerRule[];
	disable: { id: string; layer: 'user' | 'project'; file: string }[];
	overrides: LayerOverride[];
	problems: string[];
}

export type YamlParse = (text: string) => unknown;

const ID_RE = /^[A-Za-z][A-Za-z0-9]{1,5}-[A-Za-z0-9]{2,8}-[0-9]{3}$/;
const CONCERN_RE = /^[a-z0-9][a-z0-9._-]{1,80}$/;
const PHASES = ['plan', 'implement', 'review', 'debug', 'refactor'];
const MAX_RULES_PER_FILE = 200;
const MAX_RULES_TOTAL = 1000;
const MAX_FILE_BYTES = 512 * 1024;

function isObj(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function strList(value: unknown, max: number, maxLen: number): string[] | undefined {
	if (value === undefined || value === null) {
		return [];
	}
	if (!Array.isArray(value) || value.length > max || value.some(v => typeof v !== 'string' || v.length > maxLen || !v.trim())) {
		return undefined;
	}
	return value.map(v => (v as string).trim());
}

export function parseLayerText(text: string, file: string, yaml?: YamlParse): { value?: unknown; problem?: string } {
	if (text.length > MAX_FILE_BYTES) {
		return { problem: `${file}: file is larger than ${MAX_FILE_BYTES / 1024} KB, skipped` };
	}
	const trimmed = text.trim();
	if (!trimmed) {
		return { value: { rules: [] } };
	}
	try {
		if (/\.json$/i.test(file) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
			return { value: JSON.parse(trimmed) };
		}
		if (!yaml) {
			return { problem: `${file}: YAML is not supported by this host, write the file as JSON` };
		}
		return { value: yaml(text) };
	} catch (error) {
		return { problem: `${file}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
	}
}

function parseRule(raw: unknown, layer: 'user' | 'project', file: string, problems: string[]): LayerRule | undefined {
	if (!isObj(raw)) {
		problems.push(`${file}: a rule must be an object`);
		return undefined;
	}
	const where = typeof raw.id === 'string' ? `${file}: ${raw.id}` : file;
	if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
		problems.push(`${where}: id must look like PRJ-API-001 (2 to 6 letters, a group, 3 digits)`);
		return undefined;
	}
	const id = raw.id.toUpperCase();
	if (typeof raw.rule !== 'string' || raw.rule.trim().length < 10 || raw.rule.length > 800) {
		problems.push(`${where}: "rule" must be a string of 10 to 800 characters`);
		return undefined;
	}
	const status = raw.status ?? 'active';
	if (status !== 'active') {
		return undefined;
	}
	const level = raw.level ?? 'should';
	const severity = raw.severity ?? 'warn';
	if (!(LEVELS as readonly unknown[]).includes(level) || !(SEVERITIES as readonly unknown[]).includes(severity)) {
		problems.push(`${where}: level must be must|should|may and severity block|warn|hint`);
		return undefined;
	}
	const title = raw.title === undefined ? id : raw.title;
	if (typeof title !== 'string' || !title.trim() || title.length > 160) {
		problems.push(`${where}: "title" must be a string of at most 160 characters`);
		return undefined;
	}
	const concern = raw.concern === undefined ? `${layer}.${id.toLowerCase()}` : raw.concern;
	if (typeof concern !== 'string' || !CONCERN_RE.test(concern)) {
		problems.push(`${where}: "concern" must be a lower-case dotted key such as team.error-handling`);
		return undefined;
	}
	const applies = isObj(raw.applies) ? raw.applies : {};
	const lists = {
		languages: strList(applies.languages, 20, 40), frameworks: strList(applies.frameworks, 20, 40), domains: strList(applies.domains, 20, 40),
		phases: strList(applies.phases, 5, 20), globs: strList(applies.globs, 20, 200),
	};
	const topics = strList(raw.topics, 10, 40);
	const triggers = strList(raw.triggers, 30, 100);
	const queries = strList(raw.queries, 30, 160);
	const related = strList(raw.related, 20, 40);
	const refs = strList(Array.isArray(raw.refs) ? raw.refs.map(r => isObj(r) ? `${String(r.kind ?? 'ref')}:${String(r.id ?? '')}` : r) : raw.refs, 20, 200);
	if (!lists.languages || !lists.frameworks || !lists.domains || !lists.phases || !lists.globs || !topics || !triggers || !queries || !related || !refs) {
		problems.push(`${where}: applies, topics, triggers, queries, related and refs must be short lists of strings`);
		return undefined;
	}
	if (lists.phases.some(p => !PHASES.includes(p))) {
		problems.push(`${where}: applies.phases must be among ${PHASES.join(', ')}`);
		return undefined;
	}
	for (const key of ['why', 'good', 'bad'] as const) {
		if (raw[key] !== undefined && (typeof raw[key] !== 'string' || (raw[key] as string).length > 1500)) {
			problems.push(`${where}: "${key}" must be a string of at most 1500 characters`);
			return undefined;
		}
	}
	return {
		id, title: title.trim(), rule: raw.rule.trim(), level: level as LayerRule['level'], severity: severity as LayerRule['severity'], concern,
		topics, applies: { languages: lists.languages.map(ascii_lower), frameworks: lists.frameworks.map(ascii_lower), domains: lists.domains.map(ascii_lower), phases: lists.phases, globs: lists.globs },
		triggers, queries, related: related.map(r => r.toUpperCase()), why: raw.why as string | undefined, good: raw.good as string | undefined,
		bad: raw.bad as string | undefined, refs, defer: raw.defer_to_project === true || raw.deferToProject === true, layer, file,
	};
}

function parseOverride(id: string, raw: unknown, layer: 'user' | 'project', file: string, problems: string[]): LayerOverride | undefined {
	if (!ID_RE.test(id) || !isObj(raw)) {
		problems.push(`${file}: override ${id} is not valid`);
		return undefined;
	}
	const out: LayerOverride = { id: id.toUpperCase(), layer, file };
	if (raw.level !== undefined) {
		if (!(LEVELS as readonly unknown[]).includes(raw.level)) {
			problems.push(`${file}: ${id}: level must be must|should|may`);
			return undefined;
		}
		out.level = raw.level as LayerOverride['level'];
	}
	if (raw.severity !== undefined) {
		if (!(SEVERITIES as readonly unknown[]).includes(raw.severity)) {
			problems.push(`${file}: ${id}: severity must be block|warn|hint`);
			return undefined;
		}
		out.severity = raw.severity as LayerOverride['severity'];
	}
	const defer = raw.defer_to_project ?? raw.deferToProject;
	if (defer !== undefined) {
		if (typeof defer !== 'boolean') {
			problems.push(`${file}: ${id}: defer_to_project must be true or false`);
			return undefined;
		}
		out.defer = defer;
	}
	return out;
}

/** Validate the layer files. Order: user files before project files, each sorted by name; later entries win. Never throws. */
export function parseLayerSources(sources: readonly LayerSource[], yaml?: YamlParse): ParsedLayers {
	const out: ParsedLayers = { rules: [], disable: [], overrides: [], problems: [] };
	const ordered = [...sources].sort((a, b) => (a.layer === b.layer ? 0 : a.layer === 'user' ? -1 : 1) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
	for (const src of ordered) {
		try {
			if (src.problem) {
				out.problems.push(src.problem);
				continue;
			}
			const { value, problem } = parseLayerText(src.text, src.file, yaml);
			if (problem) {
				out.problems.push(problem);
				continue;
			}
			let rules: unknown[] = [];
			let disable: unknown[] = [];
			let override: Record<string, unknown> = {};
			if (Array.isArray(value)) {
				rules = value;
			} else if (isObj(value)) {
				rules = Array.isArray(value.rules) ? value.rules : value.rules === undefined ? [] : (out.problems.push(`${src.file}: "rules" must be a list`), []);
				disable = Array.isArray(value.disable) ? value.disable : value.disable === undefined ? [] : (out.problems.push(`${src.file}: "disable" must be a list of rule ids`), []);
				override = isObj(value.override) ? value.override : {};
			} else {
				out.problems.push(`${src.file}: expected a list of rules or an object with rules, disable, override`);
				continue;
			}
			if (rules.length > MAX_RULES_PER_FILE) {
				out.problems.push(`${src.file}: more than ${MAX_RULES_PER_FILE} rules, the rest is ignored`);
				rules = rules.slice(0, MAX_RULES_PER_FILE);
			}
			for (const raw of rules) {
				if (out.rules.length >= MAX_RULES_TOTAL) {
					out.problems.push(`more than ${MAX_RULES_TOTAL} layer rules, the rest is ignored`);
					break;
				}
				// An entry of an existing rule without a `rule` text is an override of that rule.
				if (isObj(raw) && typeof raw.id === 'string' && raw.rule === undefined) {
					const ov = parseOverride(raw.id, raw, src.layer, src.file, out.problems);
					if (ov) {
						out.overrides.push(ov);
					}
					continue;
				}
				const rule = parseRule(raw, src.layer, src.file, out.problems);
				if (rule) {
					out.rules.push(rule);
				}
			}
			for (const id of disable) {
				if (typeof id === 'string' && ID_RE.test(id)) {
					out.disable.push({ id: id.toUpperCase(), layer: src.layer, file: src.file });
				} else {
					out.problems.push(`${src.file}: disable entry ${JSON.stringify(id)} is not a rule id`);
				}
			}
			for (const [id, raw] of Object.entries(override)) {
				const ov = parseOverride(id, raw, src.layer, src.file, out.problems);
				if (ov) {
					out.overrides.push(ov);
				}
			}
		} catch (error) {
			out.problems.push(`${src.file}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return out;
}

// ------------------------------------------------------------------------------------------------------------
// Applying layers to a pack
// ------------------------------------------------------------------------------------------------------------

export interface AppliedLayers {
	pack: KnowledgePack;
	problems: string[];
	counts: Partial<Record<KnowledgeLayer, number>>;
}

const LAYER_CODE = { user: 2, project: 3 } as const;

function appendIndex(map: Map<string, Int32Array>, key: string, index: number): void {
	const old = map.get(key);
	const next = new Int32Array((old?.length ?? 0) + 1);
	if (old) {
		next.set(old);
	}
	next[next.length - 1] = index;
	map.set(key, next);
}

/** The extra priority the pack build gives rules about decisions (build_pack.py), so a rebuilt pool keeps the same order. */
function decisionBoost(digest: PackParams['digest'], concern: string): number {
	return digest.decision_concern_prefixes?.some(prefix => concern.startsWith(prefix)) ? digest.decision_boost ?? 0 : 0;
}

function isSecurityBlock(pack: KnowledgePack, i: number): boolean {
	return pack.severity[i] === 0 && (pack.concerns[i].startsWith('security.') || (pack.topics.get('security')?.includes(i) ?? false));
}

/** Build the pack seen by the engine: `base` plus the validated layers. Never throws; falls back to `base` on any failure. */
export function applyLayers(base: KnowledgePack, parsed: ParsedLayers, packSource: 'bundled' | 'server' = 'bundled'): AppliedLayers {
	const problems = [...parsed.problems];
	const counts: Partial<Record<KnowledgeLayer, number>> = { [packSource === 'server' ? 'server' : 'builtin']: base.n };
	try {
		if (!parsed.rules.length && !parsed.disable.length && !parsed.overrides.length) {
			return { pack: base, problems, counts };
		}
		return applyLayersUnsafe(base, parsed, packSource, problems);
	} catch (error) {
		problems.push(`layers could not be applied: ${error instanceof Error ? error.message : String(error)}`);
		return { pack: base, problems, counts };
	}
}

function applyLayersUnsafe(base: KnowledgePack, parsed: ParsedLayers, packSource: 'bundled' | 'server', problems: string[]): AppliedLayers {
	const tk = base.tokenizer;
	const n0 = base.n;
	// Later entries win by id: keep the last rule of each id.
	const lastRule = new Map<string, LayerRule>();
	for (const r of parsed.rules) {
		lastRule.set(r.id, r);
	}
	const added = [...lastRule.values()];
	const m = added.length;
	const n = n0 + m;

	const ids = [...base.ids];
	const titles = [...base.titles];
	const texts = [...base.texts];
	const concerns = [...base.concerns];
	const level = new Uint8Array(n);
	level.set(base.level);
	const severity = new Uint8Array(n);
	severity.set(base.severity);
	const defer = new Uint8Array(n);
	defer.set(base.defer);
	const layerOf = new Uint8Array(n);
	layerOf.set(base.layerOf);
	const enabled = new Uint8Array(n).fill(1);
	if (base.enabled) {
		enabled.set(base.enabled);
	}
	const byId = new Map(base.byId);

	// disable and override of built-in rules (project after user, by file order)
	const notices = (id: string, layer: string, what: string, i: number): void => {
		if (isSecurityBlock(base, i)) {
			problems.push(`notice: the ${layer} layer ${what} the security rule ${id} (block)`);
		}
	};
	for (const d of parsed.disable) {
		const i = base.byId.get(d.id);
		if (i === undefined) {
			problems.push(`${d.file}: disable ${d.id}: no such rule`);
			continue;
		}
		enabled[i] = 0;
		notices(d.id, d.layer, 'disables', i);
	}
	for (const o of parsed.overrides) {
		const i = base.byId.get(o.id);
		if (i === undefined) {
			problems.push(`${o.file}: override ${o.id}: no such rule`);
			continue;
		}
		if (o.level) {
			level[i] = LEVELS.indexOf(o.level);
		}
		if (o.severity) {
			const was = severity[i];
			severity[i] = SEVERITIES.indexOf(o.severity);
			if (was === 0 && severity[i] > 0) {
				notices(o.id, o.layer, `downgrades to ${o.severity}`, i);
			}
		}
		if (o.defer !== undefined) {
			defer[i] = o.defer ? 1 : 0;
		}
		layerOf[i] = Math.max(layerOf[i], LAYER_CODE[o.layer]);
	}

	// added rules
	const topics = new Map(base.topics);
	const facets = {
		languages: new Map(base.facets.languages), frameworks: new Map(base.facets.frameworks),
		domains: new Map(base.facets.domains), phases: new Map(base.facets.phases),
	};
	const globs = base.globs.map(([g, list]) => [g, list] as [string, Int32Array]);
	const globIndex = new Map(globs.map(([g], k) => [g, k]));
	const noGlobExtra: number[] = [];
	const triggers = new Map(base.triggers);
	const hasGlob = new Uint8Array(n);
	hasGlob.set(base.hasGlob);
	const scopeLanguages = [...base.scopeLanguages];
	const scopeFrameworks = [...base.scopeFrameworks];
	const scopeDomains = [...base.scopeDomains];
	const scopePhases = [...base.scopePhases];
	const scopeGlobs = [...base.scopeGlobs];
	const fieldLenExtra: number[][] = [[], [], [], [], []];
	const overlayPostings = new Map<string, { docs: number[]; packed: number[] }>();
	const detail = new Map<string, RuleDetail>();
	const relatedCurated = [...base.related.curated];
	const relatedComputed = [...base.related.computed];
	const params: PackParams = base.params;
	const prio = new Int32Array(n);
	prio.set(base.digestPrio);
	const concernNames = [...base.concernNames];
	const concernIndex = new Map(concernNames.map((c, i) => [c, i]));
	const concernId = new Int32Array(n);
	concernId.set(base.concernId);
	const addedIds = new Set(added.map(r => r.id));

	added.forEach((r, k) => {
		const i = n0 + k;
		// an added rule with the id of a built-in rule replaces it
		const existing = base.byId.get(r.id);
		if (existing !== undefined) {
			enabled[existing] = 0;
			notices(r.id, r.layer, 'replaces', existing);
		}
		// an added rule on the concern of a built-in rule replaces that rule (the project decides the convention)
		for (let j = 0; j < n0; j++) {
			if (base.concerns[j] === r.concern && enabled[j]) {
				enabled[j] = 0;
				notices(base.ids[j], r.layer, `replaces (same concern ${r.concern})`, j);
			}
		}
		ids.push(r.id);
		titles.push(r.title);
		texts.push(r.rule);
		concerns.push(r.concern);
		level[i] = LEVELS.indexOf(r.level);
		severity[i] = SEVERITIES.indexOf(r.severity);
		defer[i] = r.defer ? 1 : 0;
		layerOf[i] = LAYER_CODE[r.layer];
		byId.set(r.id, i);
		let c = concernIndex.get(r.concern);
		if (c === undefined) {
			c = concernNames.length;
			concernNames.push(r.concern);
			concernIndex.set(r.concern, c);
		}
		concernId[i] = c;
		for (const t of r.topics) {
			appendIndex(topics, t, i);
		}
		for (const [dim, values] of [['languages', r.applies.languages], ['frameworks', r.applies.frameworks], ['domains', r.applies.domains], ['phases', r.applies.phases]] as const) {
			if (values.length) {
				for (const v of values) {
					appendIndex(facets[dim], v, i);
				}
			} else {
				appendIndex(facets[dim], '*', i);
			}
		}
		scopeLanguages.push(r.applies.languages);
		scopeFrameworks.push(r.applies.frameworks);
		scopeDomains.push(r.applies.domains);
		scopePhases.push(r.applies.phases);
		scopeGlobs.push(r.applies.globs);
		if (r.applies.globs.length) {
			hasGlob[i] = 1;
			for (const g of r.applies.globs) {
				const at = globIndex.get(g);
				if (at === undefined) {
					globIndex.set(g, globs.length);
					globs.push([g, Int32Array.of(i)]);
				} else {
					const old = globs[at][1];
					const next = new Int32Array(old.length + 1);
					next.set(old);
					next[old.length] = i;
					globs[at] = [g, next];
				}
			}
		} else {
			noGlobExtra.push(i);
		}
		// index the rule: the same five fields, tokenised by the pack's tokenizer
		const triggerToks: string[] = [];
		for (const phrase of r.triggers) {
			const toks = tk.tokenize(phrase);
			if (toks.length && toks.length <= base.triggerMaxN) {
				const key = toks.join(' ');
				const old = triggers.get(key);
				if (!old || !old.includes(i)) {
					const next = new Int32Array((old?.length ?? 0) + 1);
					if (old) {
						next.set(old);
					}
					next[next.length - 1] = i;
					triggers.set(key, next);
				}
			}
			triggerToks.push(...toks);
		}
		const fields: string[][] = [tk.tokenize(r.title), triggerToks, r.queries.flatMap(q => tk.tokenize(q)), tk.tokenize(r.rule), tk.tokenize(r.why ?? '')];
		const tf = new Map<string, number[]>();
		fields.forEach((toks, f) => {
			fieldLenExtra[f].push(toks.length);
			for (const t of toks) {
				let row = tf.get(t);
				if (!row) {
					row = [0, 0, 0, 0, 0];
					tf.set(t, row);
				}
				row[f]++;
			}
		});
		for (const [term, row] of tf) {
			let packed = 0;
			for (let f = 0; f < 5; f++) {
				packed |= Math.min(row[f], [3, 3, 7, 7, 3][f]) << [0, 2, 4, 7, 10][f];
			}
			let entry = overlayPostings.get(term);
			if (!entry) {
				entry = { docs: [], packed: [] };
				overlayPostings.set(term, entry);
			}
			entry.docs.push(i);
			entry.packed.push(packed);
		}
		const dg = params.digest;
		const scoped = r.applies.languages.length > 0 || r.applies.frameworks.length > 0;
		prio[i] = (dg.sev[r.severity] ?? 0) + (dg.lvl[r.level] ?? 0) + (scoped ? dg.scoped_bonus : 0) + decisionBoost(dg, r.concern);
		relatedCurated.push(Int32Array.from(r.related.map(id => byId.get(id)).filter((j): j is number => j !== undefined && j !== i)));
		relatedComputed.push(new Int32Array(0));
		if (r.why || r.good || r.bad || r.refs.length) {
			detail.set(r.id, { why: r.why, good: r.good, bad: r.bad, refs: r.refs.length ? r.refs : undefined });
		}
	});
	// a related id may point at a rule added later in the same layer
	added.forEach((r, k) => {
		relatedCurated[n0 + k] = Int32Array.from(r.related.map(id => byId.get(id)).filter((j): j is number => j !== undefined && j !== n0 + k));
	});

	// priorities after overrides
	const dg = params.digest;
	for (let i = 0; i < n0; i++) {
		const scoped = base.scopeLanguages[i].length > 0 || base.scopeFrameworks[i].length > 0;
		prio[i] = (dg.sev[SEVERITIES[severity[i]]] ?? 0) + (dg.lvl[LEVELS[level[i]]] ?? 0) + (scoped ? dg.scoped_bonus : 0) + decisionBoost(dg, concerns[i]);
	}
	// digest pools, rebuilt over the merged rule set with the build's rule: top `pool` by (-priority, index) per key
	const poolSize = dg.pool;
	const poolMembers = new Map<string, number[]>();
	for (let i = 0; i < n; i++) {
		if (!enabled[i]) {
			continue;
		}
		const keys = new Set<string>([...scopeLanguages[i], ...scopeFrameworks[i], ...scopeDomains[i]]);
		if (!keys.size) {
			keys.add('*');
		}
		for (const key of keys) {
			const list = poolMembers.get(key);
			if (list) {
				list.push(i);
			} else {
				poolMembers.set(key, [i]);
			}
		}
	}
	const digestPools = new Map<string, Int32Array>();
	for (const [key, list] of poolMembers) {
		list.sort((a, b) => (prio[b] - prio[a]) || (a - b));
		digestPools.set(key, Int32Array.from(list.slice(0, poolSize)));
	}

	// merged index
	const fieldLen = base.fieldLen.map((arr, f) => {
		const next = new Int32Array(n);
		next.set(arr);
		next.set(fieldLenExtra[f], n0);
		return next;
	});
	const b = params.bm25.b;
	const norm = fieldLen.map((arr, f) => {
		const out = new Float64Array(n);
		out.set(base.norm[f]);
		for (let i = n0; i < n; i++) {
			out[i] = 1.0 - b + b * (arr[i] / base.avgLen[f]);
		}
		return out;
	});
	const mergedTerms = new Map<string, TermEntry>();
	const term = (t: string): TermEntry | undefined => {
		const hit = mergedTerms.get(t);
		if (hit) {
			return hit;
		}
		const extra = overlayPostings.get(t);
		const baseEntry = base.term(t);
		if (!extra) {
			return baseEntry;
		}
		const baseDocs = baseEntry?.docs ?? new Int32Array(0);
		const basePacked = baseEntry?.packed ?? new Uint16Array(0);
		const docs = new Int32Array(baseDocs.length + extra.docs.length);
		docs.set(baseDocs);
		docs.set(extra.docs, baseDocs.length);
		const packed = new Uint16Array(basePacked.length + extra.packed.length);
		packed.set(basePacked);
		packed.set(extra.packed, basePacked.length);
		const merged: TermEntry = { idf: baseEntry ? baseEntry.idf : base.oovIdf, docs, packed };
		mergedTerms.set(t, merged);
		return merged;
	};
	const noGlob = new Int32Array(base.noGlob.length + noGlobExtra.length);
	noGlob.set(base.noGlob);
	noGlob.set(noGlobExtra, base.noGlob.length);

	const merged: KnowledgePack = {
		...base,
		n, ids, titles, texts, concerns, concernId, concernNames, level, severity, defer, byId,
		facets, topics, globs, noGlob, hasGlob, triggers, fieldLen, norm, enabled, layerOf,
		related: { curated: relatedCurated, computed: relatedComputed },
		digestPrio: prio, digestPools,
		scopeLanguages, scopeFrameworks, scopeDomains, scopePhases, scopeGlobs,
		term,
		hasTerm: (t: string) => base.hasTerm(t) || overlayPostings.has(t),
		detailOf: (id: string) => addedIds.has(id) ? detail.get(id) : base.detailOf(id),
		hasDetail: () => base.hasDetail() || detail.size > 0,
	};
	const counts: Partial<Record<KnowledgeLayer, number>> = {};
	const baseKey: KnowledgeLayer = packSource === 'server' ? 'server' : 'builtin';
	counts[baseKey] = 0;
	for (let i = 0; i < n; i++) {
		if (!enabled[i]) {
			continue;
		}
		const key: KnowledgeLayer = layerOf[i] === 3 ? 'project' : layerOf[i] === 2 ? 'user' : baseKey;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return { pack: merged, problems, counts };
}
