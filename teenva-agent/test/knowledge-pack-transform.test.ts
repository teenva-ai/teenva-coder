import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { isEditorPack, isFullPack, recomputePackHash, toEditorLayout } from '../src/knowledge/editor-layout.ts';
import { KnowledgeEngine } from '../src/knowledge/engine.ts';
import { loadPack, loadPackText } from '../src/knowledge/pack.ts';

const FULL = fileURLToPath(new URL('./fixtures/knowledge-full-pack.json.gz', import.meta.url));
const CORE = fileURLToPath(new URL('../src/knowledge/pack.json', import.meta.url));
const DETAIL = fileURLToPath(new URL('../src/knowledge/pack-detail.json', import.meta.url));

// `knowledge-full-pack.json.gz` is the full (server) pack the bundled editor files were derived from; both are written by
// backend/knowledge/tools/build_editor_pack.py, and the backend tests fail when either is out of date.
describe('editor pack transform (TypeScript twin of build_editor_pack.py)', () => {
	const fullText = gunzipSync(readFileSync(FULL)).toString('utf8');
	const full = JSON.parse(fullText) as Record<string, unknown>;

	it('toEditorLayout of the full pack equals the committed Python output, core and detail', () => {
		const { core, detail } = toEditorLayout(full);
		assert.deepEqual(core, JSON.parse(readFileSync(CORE, 'utf8')));
		assert.deepEqual(detail, JSON.parse(readFileSync(DETAIL, 'utf8')));
	});

	it('keeps the identity of the full pack', () => {
		const { core } = toEditorLayout(full);
		assert.equal((core as { pack_hash: string }).pack_hash, full.pack_hash);
		assert.ok(isFullPack(full) && !isEditorPack(full));
		assert.ok(isEditorPack(core) && !isFullPack(core));
	});

	it('recomputes the pack hash from the raw text, and notices a change', () => {
		const ok = recomputePackHash(fullText);
		assert.ok(ok);
		assert.equal(ok.computed, ok.declared);
		assert.equal(ok.declared, full.pack_hash);
		const edited = recomputePackHash(fullText.replace('"pack_version":"', '"pack_version":"X'));
		assert.ok(edited && edited.computed !== edited.declared, 'a changed field is noticed');
		assert.equal(recomputePackHash('{"pack_hash":"x"}'), undefined, 'not shaped like a canonical pack');
	});

	it('the full pack loads directly and answers like the bundled editor pack', () => {
		const fromFull = loadPackText(fullText);
		assert.deepEqual(fromFull.problems, []);
		const bundled = loadPack(JSON.parse(readFileSync(CORE, 'utf8')));
		const a = new KnowledgeEngine(fromFull.pack!);
		const b = new KnowledgeEngine(bundled.pack!);
		for (const q of ['sql injection in a login form', 'react useEffect infinite loop', 'CORS error preflight', 'add pagination to a list endpoint']) {
			const opts = { mode: 'pull' as const, stack: { languages: ['typescript'], frameworks: [], domains: ['web'] } };
			assert.deepEqual(a.query(q, opts).text, b.query(q, opts).text, q);
		}
		assert.deepEqual(a.digest({ languages: ['python'] }, 700).ruleIds, b.digest({ languages: ['python'] }, 700).ruleIds);
	});
});

describe('bundled editor pack files', () => {
	it('the bundled core declares the hash that the full pack has, and stays within the size budget', () => {
		const text = readFileSync(CORE, 'utf8');
		assert.ok(text.length <= 600 * 1024, `core is ${(text.length / 1024).toFixed(1)} KB`);
		const core = JSON.parse(text) as { pack_hash: string; layout: string };
		assert.equal(loadPackText(text).pack?.packHash, core.pack_hash);
	});

	it('rejects shapes that are not packs, without throwing', () => {
		for (const bad of [null, 3, 'x', [], {}, { format: 99 }, { ids: [] }]) {
			const r = loadPack(bad);
			assert.equal(r.pack, undefined);
			assert.ok(r.problems.length > 0);
		}
		assert.equal(loadPackText('{ not json').pack, undefined);
	});

	it('rejects a truncated core (a download cut short)', () => {
		const text = readFileSync(CORE, 'utf8');
		assert.equal(loadPackText(text.slice(0, text.length - 5000)).pack, undefined);
	});

	it('rejects a core whose arrays disagree in length', () => {
		const core = JSON.parse(readFileSync(CORE, 'utf8')) as { titles: string[] };
		core.titles = core.titles.slice(1);
		assert.equal(loadPack(core).pack, undefined);
	});
});
