/**
 * The editor layout of the knowledge pack (PACK-FORMAT.md, section "Editor pack").
 *
 * `build_editor_pack.py` writes it for the bundled pack. A pack downloaded from the server is the FULL pack (with `why`,
 * `good`, `bad`, `refs`, vectors metadata, ...); `toEditorLayout` derives the same layout from it in TypeScript, so a
 * downloaded pack and the bundled one load through one code path. The two implementations are checked against each other
 * by `test/knowledge-pack.test.ts` (identical JSON). Pure functions, no I/O, never throws on a valid pack.
 */

import { createHash } from 'node:crypto';

export const EDITOR_LAYOUT_VERSION = 1;
export const SUPPORTED_PACK_FORMAT = 1;

const LEVEL_CODE: Record<string, string> = { must: 'm', should: 's', may: 'y' };
const SEVERITY_CODE: Record<string, string> = { block: 'b', warn: 'w', hint: 'h' };
export const POSTINGS_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

type Json = Record<string, any>;

function varint(n: number): string {
	let out = '';
	for (;;) {
		const low = n & 31;
		n = Math.floor(n / 32);
		if (n) {
			out += POSTINGS_ALPHABET[low | 32];
		} else {
			return out + POSTINGS_ALPHABET[low];
		}
	}
}

export function encodePostings(raw: readonly number[]): string {
	let out = varint(raw[0]);
	for (let i = 1; i < raw.length; i++) {
		const v = raw[i];
		const packed = v & 4095;
		out += varint(Math.floor(v / 4096)) + POSTINGS_ALPHABET[packed & 63] + POSTINGS_ALPHABET[packed >> 6];
	}
	return out;
}

function encodePostingsTable(postings: Json): string {
	const out: string[] = [];
	for (const term of Object.keys(postings).sort()) {
		out.push(term, encodePostings(postings[term]));
	}
	return out.join(' ');
}

function encodeLengths(arrays: readonly (readonly number[])[]): string[] {
	return arrays.map(a => a.map(varint).join(''));
}

function encodeConcerns(concerns: readonly string[]): { prefixes: string[]; items: string[] } {
	const prefixes: string[] = [];
	const index = new Map<string, number>();
	const items = concerns.map(c => {
		const segs = c.split('.');
		const prefix = segs.slice(0, 2).join('.');
		const rest = segs.slice(2).join('.');
		let i = index.get(prefix);
		if (i === undefined) {
			i = prefixes.length;
			index.set(prefix, i);
			prefixes.push(prefix);
		}
		return `${i}.${rest}`;
	});
	return { prefixes, items };
}

/** The editor never reads the fixtures of a detector (they are for CI). */
function encodeDetectors(detectors: Json): Json {
	const out: Json = { ...detectors };
	if (Array.isArray(out.items)) {
		out.items = out.items.map((item: Json) => {
			const { fixtures: _fixtures, ...rest } = item;
			return rest;
		});
	}
	return out;
}

function encodeTriggers(triggers: Json): string {
	return Object.keys(triggers).sort().map(key => `${key}|${(triggers[key] as number[]).join(',')}`).join(';');
}

function truthy(value: unknown): boolean {
	return Array.isArray(value) ? value.length > 0 : !!value;
}

/** True for a pack in the full (server) layout. */
export function isFullPack(raw: unknown): boolean {
	const r = raw as Json | null;
	return !!r && typeof r === 'object' && Array.isArray(r.rules) && !!r.index && typeof r.index === 'object' && typeof r.index.postings === 'object';
}

export function isEditorPack(raw: unknown): boolean {
	const r = raw as Json | null;
	return !!r && typeof r === 'object' && r.layout === 'editor' && Array.isArray(r.ids);
}

/** `[core, detail]` for a full pack. Mirrors `to_editor_layout` in `backend/knowledge/tools/build_editor_pack.py`. */
export function toEditorLayout(pack: Json): { core: Json; detail: Json } {
	const rules: Json[] = pack.rules;
	const fac: Json = pack.facets;
	const index: Json = pack.index;
	const core: Json = {
		format: pack.format,
		layout: 'editor',
		layout_version: EDITOR_LAYOUT_VERSION,
		pack_version: pack.pack_version,
		pack_hash: pack.pack_hash,
		tokenizer: pack.tokenizer,
		params: pack.params,
		vocab: pack.vocab,
		detectors: encodeDetectors(pack.detectors ?? { version: 0, items: [] }),
		redirects: pack.redirects,
		retired: pack.retired,
		ids: rules.map(r => r.id),
		titles: rules.map(r => r.title),
		texts: rules.map(r => r.rule),
		concerns: encodeConcerns(rules.map(r => r.concern)),
		level: rules.map(r => LEVEL_CODE[r.level]).join(''),
		severity: rules.map(r => SEVERITY_CODE[r.severity]).join(''),
		defer: rules.flatMap((r, i) => r.defer ? [i] : []),
		topics: fac.topics,
		facets: { languages: fac.languages, frameworks: fac.frameworks, domains: fac.domains, phases: fac.phases },
		globs: pack.globs,
		noGlob: pack.noGlob,
		triggers: encodeTriggers(pack.triggers),
		index: {
			fields: index.fields, tf_bits: index.tf_bits, len: encodeLengths(index.len), oov_idf: index.oov_idf,
			postings: encodePostingsTable(index.postings),
		},
		related: pack.related,
		digest: pack.digest,
	};
	const gate: Json = {};
	for (const [key, value] of Object.entries((pack.gate ?? {}) as Json)) {
		if (key !== 'calibration') {
			gate[key] = value;
		}
	}
	if (Object.keys(gate).length) {
		core.gate = gate;
	}
	const detailRules: Json = {};
	for (const r of rules) {
		const d: Json = {};
		for (const key of ['why', 'good', 'bad', 'refs']) {
			if (truthy(r[key])) {
				d[key] = r[key];
			}
		}
		if (Object.keys(d).length) {
			detailRules[r.id] = d;
		}
	}
	return { core, detail: { pack_hash: pack.pack_hash, rules: detailRules } };
}

/**
 * Integrity check of a downloaded full pack from its raw text: `pack_hash` is the sha256 of the canonical JSON without the
 * `pack_hash` key. The canonical file is key-sorted, so that is the text with the one `"pack_hash":"<64 hex>"` member
 * removed. Returns the recomputed hash, or undefined when the text is not shaped like a canonical pack.
 */
export function recomputePackHash(text: string): { declared: string; computed: string } | undefined {
	const re = /,"pack_hash":"([0-9a-f]{64})"/g;
	const found = [...text.matchAll(re)];
	if (found.length !== 1) {
		return undefined;
	}
	const m = found[0];
	const without = text.slice(0, m.index) + text.slice(m.index! + m[0].length);
	return { declared: m[1], computed: createHash('sha256').update(without, 'utf8').digest('hex') };
}
