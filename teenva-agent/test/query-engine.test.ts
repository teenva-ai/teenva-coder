import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	CodeIndexStore,
	LANE_WEIGHTS,
	classifyQuery,
	configureEmbedder,
	normalizeActivePaths,
	reciprocalRankFusion,
	resolveLaneWeights,
	toFtsMatch,
	toFtsPhrase,
	type CodeIndexHit,
	type QueryClass,
} from '../src/code-index/index.ts';

configureEmbedder({ enabled: false });

async function withStore<T>(run: (store: CodeIndexStore) => T | Promise<T>): Promise<T> {
	const root = mkdtempSync(path.join(tmpdir(), 'teenva-query-engine-'));
	try {
		const store = CodeIndexStore.openWorkspace(root);
		try {
			return await run(store);
		} finally {
			store.close();
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function hit(name: string, lane: CodeIndexHit['lane'] = 'fts'): CodeIndexHit {
	return { path: `${name}.ts`, symbol: name, startLine: 1, text: name, lane, score: 1 };
}

interface QueryCases {
	cases: Array<{ query: string; class: QueryClass }>;
}

function readCases(): QueryCases['cases'] {
	const parsed: unknown = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures/query-classes.json'), 'utf8'));
	const cases: QueryCases['cases'] = [];
	if (parsed && typeof parsed === 'object' && 'cases' in parsed && Array.isArray(parsed.cases)) {
		for (const item of parsed.cases) {
			if (item && typeof item.query === 'string' && typeof item.class === 'string') {
				cases.push({ query: item.query, class: item.class });
			}
		}
	}
	return cases;
}

describe('query classifier', () => {
	it('passes every row of the shared fixture', () => {
		const cases = readCases();
		assert.equal(cases.length, 49);
		for (const row of cases) {
			assert.equal(classifyQuery(row.query).class, row.class, `${row.query}`);
		}
	});

	it('extracts identifiers, paths and phrases', () => {
		const usage = classifyQuery('where is parseConfig used');
		assert.deepEqual(usage.identifiers, ['parseConfig']);
		assert.equal(usage.rewritten, 'parseConfig');

		const dotted = classifyQuery('CodeIndexStore.queryAsync');
		assert.deepEqual(dotted.identifiers, ['CodeIndexStore.queryAsync', 'CodeIndexStore', 'queryAsync']);

		const rust = classifyQuery('store::query_fts');
		assert.ok(rust.identifiers.includes('query_fts'));

		const mixed = classifyQuery('how does parseConfig and load_settings read src/config/app.ts');
		assert.equal(mixed.class, 'path');
		assert.deepEqual(mixed.paths, ['src/config/app.ts']);
		assert.ok(mixed.identifiers.includes('parseConfig') && mixed.identifiers.includes('load_settings'));

		const quoted = classifyQuery('"database is locked"');
		assert.equal(quoted.class, 'error');
		assert.equal(quoted.phrase, 'database is locked');

		const error = classifyQuery("TypeError: Cannot read properties of undefined (reading 'path')");
		assert.match(error.phrase ?? '', /^Cannot read properties of undefined/);

		const concept = classifyQuery('how does the code index decide which files to skip');
		assert.equal(concept.class, 'concept');
		assert.ok(!/\b(how|does|the)\b/.test(concept.rewritten), concept.rewritten);
		assert.ok(concept.rewritten.includes('index'));

		assert.equal(classifyQuery('try/catch handling in the retry loop').class, 'concept');
		assert.equal(classifyQuery('console.log output looks wrong').class, 'concept');
	});

	it('exports the lane weight table and lets callers override it', () => {
		// The rule behind the numbers, not the numbers: tuning a weight must not break this test.
		const { symbol, ...others } = LANE_WEIGHTS.identifier;
		assert.ok(symbol > Math.max(...Object.values(others)), 'an identifier query is led by the symbol lane');
		// 17 Dec 2026 tuning (rag-eval.md "Weight tuning, editor"): usage drops the neural lane, error keeps a small one.
		assert.equal(LANE_WEIGHTS.usage.neural, 0, 'any neural weight above ~0.02 lifts a neural hit over the best call site');
		assert.equal(LANE_WEIGHTS.error.neural, 0.3);
		assert.equal(LANE_WEIGHTS.error.fts, 3);
		assert.ok(LANE_WEIGHTS.concept.fts > LANE_WEIGHTS.concept.hash, 'the weak hash lane must not outrank full-text hits');
		assert.equal(LANE_WEIGHTS.usage.ref, 3);
		assert.equal(LANE_WEIGHTS.path.path, 3);
		assert.equal(resolveLaneWeights('identifier', { identifier: { symbol: 9 } }).symbol, 9);
		assert.equal(resolveLaneWeights('identifier', { symbol: 7 }).symbol, 7);
		assert.equal(resolveLaneWeights('identifier').symbol, 3);
	});

	it('keeps every class usable without the neural lane (the neural-off tier has no other table)', () => {
		for (const [cls, weights] of Object.entries(LANE_WEIGHTS)) {
			const lexical = Object.entries(weights).filter(([lane]) => lane !== 'neural').reduce((sum, [, value]) => sum + value, 0);
			assert.ok(lexical > 0, cls);
			assert.ok(weights.fts > 0 || weights.symbol > 0, `${cls} needs a text or symbol lane`);
		}
		// The call sites of a usage query come from the lexical lanes (ref, symbol); full-text may not be the leading one.
		assert.ok(LANE_WEIGHTS.usage.ref > LANE_WEIGHTS.usage.fts);
		// Error messages are matched literally: full-text leads, neural stays below it.
		assert.ok(LANE_WEIGHTS.error.fts > LANE_WEIGHTS.error.neural);
	});

	it('tells flat and nested overrides apart by value, so the nested `path` class works (path is also a lane name)', () => {
		const base = LANE_WEIGHTS.path;
		// Nested, class `path`: an object under the key `path` is a class row, not the path lane.
		const nested = resolveLaneWeights('path', { path: { symbol: 0.3, neural: 0 } });
		assert.equal(nested.symbol, 0.3);
		assert.equal(nested.neural, 0);
		assert.equal(nested.path, base.path, 'the path lane itself is untouched');
		assert.equal(nested.fts, base.fts);
		// Flat, any class: a number under the key `path` is the path lane.
		assert.equal(resolveLaneWeights('concept', { path: 2 }).path, 2);
		assert.equal(resolveLaneWeights('path', { path: 2, symbol: 0.5 }).symbol, 0.5);
		assert.equal(resolveLaneWeights('path', { path: 2, symbol: 0.5 }).path, 2);
		// Nested rows of other classes do not leak into this class, and a nested table works for every class.
		assert.deepEqual(resolveLaneWeights('concept', { path: { symbol: 0.3 } }), LANE_WEIGHTS.concept);
		assert.equal(resolveLaneWeights('error', { path: { symbol: 0.3 }, error: { fts: 9 } }).fts, 9);
		assert.equal(resolveLaneWeights('identifier', { identifier: { path: 0.1 } }).path, 0.1);
		// Junk values are ignored in both forms.
		assert.deepEqual(resolveLaneWeights('path', { path: { symbol: -1, fts: Number.NaN } } as never), base);
		assert.deepEqual(resolveLaneWeights('path', {} as never), base);
	});

	it('applies TEENVA_CODER_LANE_WEIGHTS (nested per class, including the path class) under the explicit overrides', () => {
		const saved = process.env.TEENVA_CODER_LANE_WEIGHTS;
		try {
			process.env.TEENVA_CODER_LANE_WEIGHTS = JSON.stringify({ path: { symbol: 0.3, neural: 0 }, concept: { neural: 0.5 } });
			assert.equal(resolveLaneWeights('path').symbol, 0.3);
			assert.equal(resolveLaneWeights('path').neural, 0);
			assert.equal(resolveLaneWeights('path').path, LANE_WEIGHTS.path.path);
			assert.equal(resolveLaneWeights('concept').neural, 0.5);
			assert.equal(resolveLaneWeights('error').neural, LANE_WEIGHTS.error.neural, 'other classes keep their defaults');
			assert.equal(resolveLaneWeights('path', { path: { symbol: 2 } }).symbol, 2, 'explicit nested overrides win over the env');
			assert.equal(resolveLaneWeights('path', { symbol: 5 }).symbol, 5, 'explicit flat overrides win over the env');
			assert.equal(resolveLaneWeights('path', { path: { symbol: 2 } }).neural, 0, 'and the env still applies to the other lanes');
		} finally {
			if (saved === undefined) {
				delete process.env.TEENVA_CODER_LANE_WEIGHTS;
			} else {
				process.env.TEENVA_CODER_LANE_WEIGHTS = saved;
			}
		}
	});

	it('normalises active paths from the editor', () => {
		const root = '/work/repo';
		assert.deepEqual(
			normalizeActivePaths(['/work/repo/src/a.ts', 'file:///work/repo/src/b%20c.ts', './src/d.ts', '/elsewhere/x.ts', 'src\\e.ts', '/work/repo/src/a.ts'], root),
			['src/a.ts', 'src/b c.ts', 'src/d.ts', 'src/e.ts'],
		);
	});
});

describe('weighted reciprocal rank fusion', () => {
	it('keeps the unweighted form and lets weights reorder or drop lanes', () => {
		const lanes = [[hit('a'), hit('b')], [hit('b'), hit('a')]];
		const plain = reciprocalRankFusion(lanes, 5);
		assert.equal(plain.length, 2);
		assert.equal(plain[0].score, plain[1].score);

		assert.equal(reciprocalRankFusion(lanes, 5, 60, [3, 1])[0].symbol, 'a');
		assert.equal(reciprocalRankFusion(lanes, 5, 60, [1, 3])[0].symbol, 'b');
		assert.deepEqual(reciprocalRankFusion(lanes, 5, 60, [1, 0]).map(item => item.symbol), ['a', 'b']);
		assert.deepEqual(reciprocalRankFusion([[hit('a')], [hit('z')]], 5, 60, [0, 1]).map(item => item.symbol), ['z']);
	});
});

describe('query engine', () => {
	it('sets queryClass, mentions it in the note, and skips zero-weight lanes', async () => {
		await withStore(async store => {
			store.upsertFile('src/config.ts', 'export function parseConfig(raw: string) {\n  return JSON.parse(raw);\n}\n');
			const calls: string[] = [];
			const spy = store as unknown as { queryHash: (query: string, limit: number) => CodeIndexHit[] };
			const original = spy.queryHash.bind(store);
			spy.queryHash = (query, limit) => {
				calls.push(query);
				return original(query, limit);
			};

			const identifier = store.query('parseConfig');
			assert.equal(identifier.queryClass, 'identifier');
			assert.match(identifier.note, /identifier/);
			assert.equal(calls.length, 0, 'hash lane has weight 0 for identifiers');

			const concept = store.query('how do we parse the configuration?');
			assert.equal(concept.queryClass, 'concept');
			assert.equal(calls.length, 1);

			store.query('how do we parse the configuration?', 5, { laneWeights: { concept: { hash: 0 } } });
			assert.equal(calls.length, 1, 'an override of 0 skips the lane');

			const asynchronous = await store.queryAsync('parseConfig', 5);
			assert.equal(asynchronous.queryClass, 'identifier');
			assert.match(asynchronous.note, /Query: identifier/);
			assert.equal(asynchronous.hits[0]?.symbol, 'parseConfig');
		});
	});

	it('looks up every identifier token: "where is parseConfig used" finds the definition and the usage', async () => {
		await withStore(store => {
			store.upsertFile('src/config.ts', 'export function parseConfig(raw: string) {\n  return JSON.parse(raw);\n}\n');
			store.upsertFile('src/loader.ts', 'export function loadSettings(raw: string) {\n  return normalize(raw);\n}\n');
			store.upsertFile('src/app.ts', "import { parseConfig } from './config';\nexport function boot() {\n  return parseConfig('{}');\n}\n");
			const result = store.query('where is parseConfig used', 10);
			const paths = result.hits.map(item => item.path);
			assert.ok(paths.includes('src/config.ts'), 'definition');
			assert.ok(paths.includes('src/app.ts'), 'usage');
			assert.equal(result.queryClass, 'usage');

			const both = store.query('parseConfig loadSettings', 10);
			const found = new Set(both.hits.filter(item => item.lane === 'symbol' || item.lane === 'ref').map(item => item.symbol));
			assert.ok(found.has('parseConfig') && found.has('loadSettings'), [...found].join(','));

			const dotted = store.query('Loader.loadSettings', 10);
			assert.ok(dotted.hits.some(item => item.symbol === 'loadSettings'));
		});
	});

	it('falls back from AND to OR with prefix terms for long natural-language queries', async () => {
		await withStore(store => {
			store.upsertFile('src/zebra.ts', 'export function groom() {\n  // the zebra frobnicator keeps stripes tidy\n  return 1;\n}\n');
			const query = 'explain how the zebra frobnicator handles quantum widgets';
			assert.ok(toFtsMatch(query, 'and')?.includes('"quantum"'));
			assert.match(toFtsMatch(query, 'or') ?? '', /"zebra"\* OR /);
			const hits = store.query(query, 5).hits;
			assert.ok(hits.some(item => item.path === 'src/zebra.ts'), 'OR fallback finds the file');
			const prefix = store.query('frobnic', 5).hits;
			assert.ok(prefix.some(item => item.path === 'src/zebra.ts'), 'prefix term');
		});
	});

	it('keeps FTS query construction injection-safe', async () => {
		const match = toFtsMatch('foo" OR "bar) NEAR(x', 'and') ?? '';
		assert.match(match, /^("[a-z0-9_]+"\s?)+$/);
		const or = toFtsMatch('foo" OR "bar) NEAR(x', 'or') ?? '';
		assert.match(or, /^"[a-z0-9_]+"\*( OR "[a-z0-9_]+"\*)*$/);
		assert.equal(toFtsPhrase('a" OR "b'), '"a or b"');
		await withStore(store => {
			store.upsertFile('src/a.ts', 'export const x = 1;\n');
			assert.doesNotThrow(() => store.query('foo" OR "bar) NEAR(x ***', 5));
			assert.doesNotThrow(() => store.query('"unterminated phrase', 5));
		});
	});

	it('treats quoted error text as a phrase query first', async () => {
		await withStore(store => {
			store.upsertFile('src/db.ts', 'export function open() {\n  throw new Error("database is locked");\n}\n');
			store.upsertFile('src/notes.ts', 'export function notes() {\n  // is the database ever locked? check the locked flag, database file is here\n  return 1;\n}\n');
			const result = store.query('"database is locked"', 5);
			assert.equal(result.queryClass, 'error');
			assert.equal(result.hits[0]?.path, 'src/db.ts');
		});
	});

	it('weights symbol and path columns above body text in bm25', async () => {
		await withStore(store => {
			store.upsertFile(
				'src/notes.ts',
				`export function describe() {\n  ${'// dispatcher dispatcher dispatcher dispatcher dispatcher\n  '.repeat(2)}return 1;\n}\n`,
			);
			store.upsertFile('src/events.ts', 'export function dispatcher() {\n  return 2;\n}\n');
			for (let index = 0; index < 8; index++) {
				store.upsertFile(`src/filler${index}.ts`, `export function filler${index}() {\n  return ${index};\n}\n`);
			}
			const internals = store as unknown as { queryFts: (query: string, limit: number) => CodeIndexHit[] };
			const hits = internals.queryFts('dispatcher', 5);
			assert.equal(hits.length, 2);
			assert.equal(hits[0].path, 'src/events.ts');
			// Plain bm25 (equal column weights) ranks the body-heavy file first, so the weights are what decide this.
			const db = (store as unknown as { db: { prepare(sql: string): { all(): Array<{ path: string; rank: number }> } } }).db;
			const plain = db.prepare("SELECT c.path AS path, bm25(chunks_fts) AS rank FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid WHERE chunks_fts MATCH 'dispatcher' ORDER BY rank").all();
			assert.equal(plain[0].path, 'src/notes.ts');
		});
	});

	it('boosts active paths above the mtime boost', async () => {
		await withStore(async store => {
			const body = (name: string) => `export function computeTotal() {\n  return '${name}';\n}\n`;
			// a.ts was just modified (1.25x recency); b.ts is old but the user has it open.
			store.upsertFile('src/a.ts', body('a'), Date.now());
			store.upsertFile('src/b.ts', body('b'), Date.now() - 400 * 86_400_000);
			const plain = store.query('computeTotal', 6);
			assert.equal(plain.hits[0].path, 'src/a.ts');
			const boosted = store.query('computeTotal', 6, { activePaths: ['src/b.ts'] });
			assert.equal(boosted.hits[0].path, 'src/b.ts');

			const asyncPlain = await store.queryAsync('computeTotal', 6);
			assert.equal(asyncPlain.hits[0].path, 'src/a.ts');
			const asyncBoosted = await store.queryAsync('computeTotal', 6, { activePaths: ['src/b.ts'] });
			assert.equal(asyncBoosted.hits[0].path, 'src/b.ts');
		});
	});
});
