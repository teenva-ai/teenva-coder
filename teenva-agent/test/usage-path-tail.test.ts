import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
	demoteDefinitions,
	keepTail,
	pathPinEnabled,
	pinExactPaths,
	tailKeepEnabled,
	usageOrderEnabled,
	type UsageRole,
} from '../src/code-index/collapse.ts';
import { classifyQuery } from '../src/code-index/query-class.ts';
import { CodeIndexStore, pathMatchScore, type CodeIndexHit } from '../src/code-index/store.ts';
import { createEmbedder } from '../src/code-index/embeddings.ts';

function hit(filePath: string, score: number, extra: Partial<CodeIndexHit> = {}): CodeIndexHit {
	return { path: filePath, symbol: filePath, startLine: 1, text: '', lane: 'fts', score, ...extra };
}

const SWITCHES = ['TEENVA_USAGE_ORDER', 'TEENVA_PATH_PIN', 'TEENVA_TAIL_KEEP'] as const;
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
	saved = Object.fromEntries(SWITCHES.map(name => [name, process.env[name]]));
	for (const name of SWITCHES) {
		delete process.env[name];
	}
});
afterEach(() => {
	for (const name of SWITCHES) {
		if (saved[name] === undefined) {
			delete process.env[name];
		} else {
			process.env[name] = saved[name];
		}
	}
});

describe('demoteDefinitions (usage ordering)', () => {
	const role = (hits: CodeIndexHit[]): ((h: CodeIndexHit) => UsageRole) => h => (h.path === 'def.ts' ? 'definition' : h.path.startsWith('ref') ? 'reference' : 'other');

	it('moves the definition after the last call site and keeps it in the list', () => {
		const hits = [hit('def.ts', 0.9), hit('other.ts', 0.8), hit('ref1.ts', 0.7), hit('ref2.ts', 0.6), hit('tail.ts', 0.5)];
		const out = demoteDefinitions(hits, role(hits));
		assert.deepEqual(out.map(h => h.path), ['other.ts', 'ref1.ts', 'ref2.ts', 'def.ts', 'tail.ts']);
		assert.equal(out.length, hits.length);
		// scores stay sorted, so a later sort by score keeps the order
		assert.ok(out.every((h, index) => index === 0 || h.score <= out[index - 1].score));
	});

	it('does nothing without a definition, without a call site, or when the definition is already last', () => {
		const noDef = [hit('ref1.ts', 0.9), hit('other.ts', 0.5)];
		assert.deepEqual(demoteDefinitions(noDef, role(noDef)).map(h => h.path), ['ref1.ts', 'other.ts']);
		const noRef = [hit('def.ts', 0.9), hit('other.ts', 0.5)];
		assert.deepEqual(demoteDefinitions(noRef, role(noRef)).map(h => h.path), ['def.ts', 'other.ts']);
		const already = [hit('ref1.ts', 0.9), hit('def.ts', 0.5)];
		assert.deepEqual(demoteDefinitions(already, role(already)).map(h => h.path), ['ref1.ts', 'def.ts']);
	});

	it('does not mutate its input', () => {
		const hits = [hit('def.ts', 0.9), hit('ref1.ts', 0.7)];
		const copy = JSON.parse(JSON.stringify(hits));
		demoteDefinitions(hits, role(hits));
		assert.deepEqual(hits, copy);
	});
});

describe('pinExactPaths', () => {
	const fallback = (filePath: string): CodeIndexHit => hit(filePath, 0, { lane: 'path' });

	it('puts files named exactly first and keeps the order inside both groups', () => {
		const hits = [hit('codingAgentPlanGuard.ts', 0.9), hit('x.ts', 0.8), hit('plan-guard.ts', 0.5), hit('plan-guard.ts', 0.4, { startLine: 9 })];
		const out = pinExactPaths(hits, ['plan-guard.ts'], fallback);
		assert.deepEqual(out.map(h => `${h.path}:${h.startLine}`), ['plan-guard.ts:1', 'plan-guard.ts:9', 'codingAgentPlanGuard.ts:1', 'x.ts:1']);
		assert.ok(out.every((h, index) => index === 0 || h.score <= out[index - 1].score));
	});

	it('adds a path hit for a named file that has none, at most three of them', () => {
		const out = pinExactPaths([hit('a.ts', 0.5)], ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts'], fallback);
		assert.deepEqual(out.map(h => h.path), ['n1.ts', 'n2.ts', 'n3.ts', 'a.ts']);
		assert.equal(out[0].lane, 'path');
	});

	it('returns the list unchanged when nothing is named', () => {
		const hits = [hit('a.ts', 0.5)];
		assert.deepEqual(pinExactPaths(hits, [], fallback), hits);
	});
});

describe('keepTail', () => {
	const ranked = Array.from({ length: 10 }, (_, index) => hit(`r${index}.ts`, 1 - index / 20));

	it('gives a slot in ranks 6 to limit to a file the balanced fusion ranks in its top limit', () => {
		const balanced = [hit('r0.ts', 0.03), hit('lost.ts', 0.02), hit('r1.ts', 0.019)];
		const out = keepTail(ranked, balanced, 10);
		assert.equal(out.length, 10);
		assert.ok(out.some(h => h.path === 'lost.ts'));
		// the first five are untouched
		assert.deepEqual(out.slice(0, 5).map(h => h.path), ranked.slice(0, 5).map(h => h.path));
		// the bottom of the list made room: r9 was dropped, files balanced also ranks were kept
		assert.ok(!out.some(h => h.path === 'r9.ts'));
		assert.ok(out.some(h => h.path === 'r0.ts') && out.some(h => h.path === 'r1.ts'));
	});

	it('changes nothing when every balanced file is already present', () => {
		const balanced = [hit('r2.ts', 0.03), hit('r7.ts', 0.02)];
		assert.deepEqual(keepTail(ranked, balanced, 10).map(h => h.path), ranked.map(h => h.path));
	});

	it('swaps at most three files and never touches the protected ranks', () => {
		const balanced = ['a', 'b', 'c', 'd', 'e'].map((name, index) => hit(`${name}.ts`, 0.03 - index / 1000));
		const out = keepTail(ranked, balanced, 10);
		assert.equal(out.length, 10);
		assert.equal(out.filter(h => balanced.some(b => b.path === h.path)).length, 3);
		assert.deepEqual(out.slice(0, 5).map(h => h.path), ranked.slice(0, 5).map(h => h.path));
	});

	it('fills a free slot before replacing anything', () => {
		const short = ranked.slice(0, 8);
		const out = keepTail(short, [hit('lost.ts', 0.02)], 10);
		assert.equal(out.length, 9);
		assert.deepEqual(out.slice(0, 8).map(h => h.path), short.map(h => h.path));
	});
});

describe('switches', () => {
	it('default on, off with the env value off', () => {
		assert.equal(usageOrderEnabled(), true);
		assert.equal(pathPinEnabled(), true);
		assert.equal(tailKeepEnabled(), true);
		process.env.TEENVA_USAGE_ORDER = 'off';
		process.env.TEENVA_PATH_PIN = 'OFF';
		process.env.TEENVA_TAIL_KEEP = ' off ';
		assert.equal(usageOrderEnabled(), false);
		assert.equal(pathPinEnabled(), false);
		assert.equal(tailKeepEnabled(), false);
		process.env.TEENVA_USAGE_ORDER = 'on';
		assert.equal(usageOrderEnabled(), true);
	});
});

describe('pathMatchScore', () => {
	const score = pathMatchScore;

	it('ranks an exact basename above a longer name that contains it', () => {
		assert.equal(score('teenva-agent/src/plan-guard.ts', 'plan-guard.ts'), 100);
		const substring = score('ext/codingAgentPlanGuard.ts', 'plan-guard.ts');
		assert.ok(substring > 0 && substring < 50, `substring match scored ${substring}`);
		assert.ok(score('ext/planGuard.ts', 'plan-guard.ts') > substring, 'same name with other separators beats a substring');
		assert.ok(score('ext/planGuard.ts', 'plan-guard.ts') < 100);
	});

	it('takes the basename with or without its extension, and not the test file', () => {
		assert.equal(score('src/turn-timing.ts', 'turn-timing'), 100);
		assert.ok(score('test/turn-timing.test.ts', 'turn-timing') < 100);
		assert.equal(score('test/turn-timing.test.ts', 'turn-timing.test'), 100);
	});

	it('matches a suffix path and not the same name in another directory', () => {
		assert.equal(score('ext/extraTools/codeIntelTools.ts', 'extraTools/codeIntelTools.ts'), 100);
		assert.equal(score('ext/extraTools/codeIntelTools.ts', 'extraTools/codeIntelTools'), 100);
		const other = score('ext/other/codeIntelTools.ts', 'extraTools/codeIntelTools.ts');
		assert.ok(other > 0 && other < 100, `other directory scored ${other}`);
		assert.equal(score('ext/extraTools/register.ts', 'extraTools/codeIntelTools.ts'), 0);
	});

	it('matches a file that is the tail of a longer needle (absolute path, ../)', () => {
		assert.equal(score('tnv/utils/tool_sandbox.py', '/home/u/proj/tnv/utils/tool_sandbox.py'), 100);
		assert.equal(score('tnv/utils/tool_sandbox.py', '../utils/tool_sandbox.py'), 100);
		assert.equal(score('tnv/utils/utils.py', 'rate_limit.py'), 0);
	});
});

describe('classifier extracts relative suffix paths', () => {
	it('drops leading ./ and ../ segments', () => {
		assert.deepEqual(classifyQuery('where is ../utils/tool_sandbox.py').paths, ['utils/tool_sandbox.py']);
		assert.deepEqual(classifyQuery('./src/store.ts').paths, ['src/store.ts']);
		assert.deepEqual(classifyQuery('extraTools/codeIntelTools.ts').paths, ['extraTools/codeIntelTools.ts']);
	});
});

function makeStore(files: Record<string, string>, embedder = createEmbedder({ enabled: false })): { store: CodeIndexStore; root: string } {
	const root = mkdtempSync(path.join(tmpdir(), 'teenva-usage-path-'));
	const store = CodeIndexStore.openWorkspace(root, embedder);
	for (const [name, content] of Object.entries(files)) {
		store.upsertFile(name, content);
	}
	return { store, root };
}

describe('usage ordering in the store', () => {
	const files = {
		'src/core.ts': 'export function computeThing(x: number) {\n\treturn x * 2;\n}\n',
		'src/app.ts': "import { computeThing } from './core';\nexport function run() {\n\treturn computeThing(2);\n}\n",
		'test/core.test.ts': "import { computeThing } from '../src/core';\nexport function check() {\n\treturn computeThing(3);\n}\n",
	};

	it('ranks call sites above the definition, which stays in the list', async () => {
		const { store, root } = makeStore(files);
		try {
			for (const hits of [store.query('who calls computeThing', 8).hits, (await store.queryAsync('who calls computeThing', 8)).hits]) {
				assert.notEqual(hits[0].path, 'src/core.ts');
				assert.ok(hits.some(h => h.path === 'src/core.ts'), 'the definition is still returned');
				const firstDef = hits.findIndex(h => h.path === 'src/core.ts');
				const lastRef = Math.max(...hits.map((h, index) => (h.path === 'src/app.ts' || h.path === 'test/core.test.ts' ? index : -1)));
				assert.ok(firstDef > lastRef, `definition at ${firstDef}, last call site at ${lastRef}`);
			}
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('TEENVA_USAGE_ORDER=off keeps the definition first', async () => {
		const { store, root } = makeStore(files);
		process.env.TEENVA_USAGE_ORDER = 'off';
		try {
			assert.equal(store.query('who calls computeThing', 8).hits[0].path, 'src/core.ts');
			assert.equal((await store.queryAsync('who calls computeThing', 8)).hits[0].path, 'src/core.ts');
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('leaves other classes alone: an identifier query still puts the definition first', () => {
		const { store, root } = makeStore(files);
		try {
			assert.equal(store.query('computeThing', 8).hits[0].path, 'src/core.ts');
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('path matching in the store', () => {
	const files = {
		'src/plan-guard.ts': 'export function check(input: string) {\n\treturn input;\n}\n',
		'ext/codingAgentPlanGuard.ts': 'export function registerGuard() {\n\treturn 1;\n}\n',
		'ext/extraTools/codeIntelTools.ts': 'export function intelTool() {\n\treturn 1;\n}\n',
		'ext/other/codeIntelTools.ts': 'export function otherTool() {\n\treturn 2;\n}\n',
		'ext/extraTools/register.ts': "import { intelTool } from './codeIntelTools';\nexport function register() {\n\treturn intelTool();\n}\n",
		'src/turn-timing.ts': 'export function timing() {\n\treturn 1;\n}\n',
		'test/turn-timing.test.ts': "import { timing } from '../src/turn-timing';\nexport function t() {\n\treturn timing();\n}\n",
	};

	it('exact basename first, then the longer name', () => {
		const { store, root } = makeStore(files);
		try {
			const hits = store.query('plan-guard.ts', 8).hits;
			assert.equal(hits[0].path, 'src/plan-guard.ts');
			const lane = (store as unknown as { queryPaths(q: string, l: number, c: unknown): CodeIndexHit[] })
				.queryPaths('plan-guard.ts', 8, classifyQuery('plan-guard.ts'));
			assert.equal(lane[0].path, 'src/plan-guard.ts');
			assert.ok(lane.findIndex(h => h.path === 'ext/codingAgentPlanGuard.ts') > 0, 'the longer name is a weaker path match');
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('suffix path first, same file name in another directory after it', () => {
		const { store, root } = makeStore(files);
		try {
			const hits = store.query('extraTools/codeIntelTools.ts', 8).hits;
			assert.equal(hits[0].path, 'ext/extraTools/codeIntelTools.ts');
			const lane = (store as unknown as { queryPaths(q: string, l: number, c: unknown): CodeIndexHit[] })
				.queryPaths('extraTools/codeIntelTools.ts', 8, classifyQuery('extraTools/codeIntelTools.ts'));
			assert.deepEqual(lane.map(h => h.path), ['ext/extraTools/codeIntelTools.ts', 'ext/other/codeIntelTools.ts']);
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('a bare file name without extension finds the file, not its test', () => {
		const { store, root } = makeStore(files);
		try {
			assert.equal(store.query('turn-timing', 8).hits[0].path, 'src/turn-timing.ts');
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
});

/** Vectors that put "plan guard" text and queries on one axis, so neural ranks the longer name first. */
function planGuardEmbedder() {
	const dims = 32;
	const vector = (text: string): number[] => {
		const out = new Array<number>(dims).fill(0);
		out[/plan/i.test(text) && /guard/i.test(text) ? 0 : 1] = 1;
		return out;
	};
	return createEmbedder({ enabled: true, dims, model: 'fake-plan-guard', embedTexts: async texts => texts.map(vector) });
}

describe('exact path pin against neural hits', () => {
	const files = {
		'src/plan-guard.ts': 'export function check(input: string) {\n\treturn input;\n}\n',
		'ext/codingAgentPlanGuard.ts': 'export function registerPlanGuard() {\n\treturn 1;\n}\n',
	};

	async function build(): Promise<{ store: CodeIndexStore; root: string }> {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-path-pin-'));
		const store = CodeIndexStore.openWorkspace(root, planGuardEmbedder());
		for (const [name, content] of Object.entries(files)) {
			await store.upsertFileAsync(name, content);
		}
		return { store, root };
	}

	it('keeps the named file first although a neural hit prefers the longer name', async () => {
		const { store, root } = await build();
		try {
			const result = await store.queryAsync('plan-guard.ts', 8);
			assert.equal(result.hits[0].path, 'src/plan-guard.ts');
			assert.ok(result.hits.some(h => h.path === 'ext/codingAgentPlanGuard.ts'));
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('TEENVA_PATH_PIN=off skips the pin (the neural hit on the longer name leads again)', async () => {
		const { store, root } = await build();
		process.env.TEENVA_PATH_PIN = 'off';
		try {
			const result = await store.queryAsync('plan-guard.ts', 8);
			assert.equal(result.hits[0].path, 'ext/codingAgentPlanGuard.ts');
			assert.ok(result.hits.some(h => h.path === 'src/plan-guard.ts'));
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
});

/** Decoys and the query share one vector axis, the target file sits on another: neural fills the top ten with decoys. */
function decoyEmbedder() {
	const dims = 32;
	const vector = (text: string): number[] => {
		const out = new Array<number>(dims).fill(0);
		out[/zebra/i.test(text) && !/how does/i.test(text) ? 1 : 0] = 1;
		return out;
	};
	return createEmbedder({ enabled: true, dims, model: 'fake-decoy', embedTexts: async texts => texts.map(vector) });
}

describe('tail guarantee in the store', () => {
	async function build(): Promise<{ store: CodeIndexStore; root: string }> {
		const root = mkdtempSync(path.join(tmpdir(), 'teenva-tail-'));
		const store = CodeIndexStore.openWorkspace(root, decoyEmbedder());
		for (let index = 0; index < 14; index++) {
			await store.upsertFileAsync(`src/decoy${index}.ts`, `export function decoy${index}() {\n\treturn ${index};\n}\n`);
		}
		for (const name of ['target', 'target2', 'target3']) {
			await store.upsertFileAsync(`src/${name}.ts`, `export function zebraWidget_${name}() {\n\treturn 1;\n}\n`);
		}
		return { store, root };
	}

	it('keeps a full-text hit that the heavier neural lane would push out of the list', async () => {
		const { store, root } = await build();
		try {
			const result = await store.queryAsync('how does the zebra widget work', 6);
			assert.equal(result.queryClass, 'concept');
			assert.equal(result.hits.length, 6);
			assert.ok(result.hits.slice(0, 5).every(h => h.lane === 'neural'), 'ranks 1 to 5 are untouched');
			assert.ok(result.hits[5].path.startsWith('src/target'), `the last slot goes to the full-text hit, got ${result.hits[5].path}`);
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('TEENVA_TAIL_KEEP=off gives the fused list as before', async () => {
		const { store, root } = await build();
		process.env.TEENVA_TAIL_KEEP = 'off';
		try {
			const result = await store.queryAsync('how does the zebra widget work', 6);
			assert.ok(!result.hits.some(h => h.path.startsWith('src/target')), 'without the guarantee the neural decoys fill the list');
		} finally {
			store.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
});
