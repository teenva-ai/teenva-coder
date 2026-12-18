import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	CodeIndexStore,
	QualityBaseline,
	buildRepoMap,
	captureApiSnapshot,
	checkDocsSync,
	checkQuality,
	configureEmbedder,
	detectPatterns,
	ensureTreeSitter,
	formatArchitecture,
	formatDocsSync,
	formatQuality,
	formatRefactorSignals,
	localRefactorSignals,
	measureFile,
	qualityGate,
} from '../src/index.ts';
import { stripNonCode, FUNCTION_CODE_LINES } from '../src/code-index/quality.ts';
import { diffApi, indexDocs, normalizeRoute, routeMentions, symbolMentions } from '../src/code-index/docs-sync.ts';

configureEmbedder({ enabled: false });

interface Workspace {
	root: string;
	store: CodeIndexStore;
	write(file: string, content: string): Promise<void>;
	index(file: string, content: string): Promise<void>;
}

async function withWorkspace<T>(run: (ws: Workspace) => Promise<T> | T): Promise<T> {
	await ensureTreeSitter();
	const root = mkdtempSync(path.join(tmpdir(), 'teenva-static-'));
	const store = CodeIndexStore.openWorkspace(root);
	const ws: Workspace = {
		root,
		store,
		async write(file, content) {
			mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			writeFileSync(path.join(root, file), content);
		},
		async index(file, content) {
			await ws.write(file, content);
			await store.upsertFileAsync(file, content);
		},
	};
	try {
		return await run(ws);
	} finally {
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
}

/** A function with `statements` simple statements, each on its own line. */
function fn(name: string, statements: number, params = 'a: number'): string {
	const body = Array.from({ length: statements }, (_, index) => `  total += ${index} * a;`).join('\n');
	return `export function ${name}(${params}): number {\n  let total = 0;\n${body}\n  return total;\n}\n`;
}

describe('patterns (4.5.F2)', () => {
	it('reports a pattern only with enough evidence', () => {
		const two = detectPatterns({
			files: [{ path: 'src/user.repository.ts' }, { path: 'src/order.repository.ts' }, { path: 'src/main.ts' }],
			types: [{ path: 'src/user.repository.ts', name: 'UserRepository', kind: 'class_declaration', signature: 'class UserRepository' }],
		});
		assert.deepEqual(two.lines, [], 'two repository files are not a pattern');
		const three = detectPatterns({
			files: ['user', 'order', 'product'].map(name => ({ path: `src/${name}.repository.ts` })),
		});
		assert.match(three.lines[0], /^Patterns: repository \(3 files\)/);
	});

	it('detects DI, ORM, MVC layout, strategy-like interfaces and keeps to three lines', () => {
		const files = [
			...['a', 'b', 'c', 'd', 'e'].map(name => ({ path: `src/${name}.service.ts`, language: 'typescript' })),
			...['models/a.ts', 'models/b.ts', 'views/a.ts', 'views/b.ts', 'controllers/a.ts', 'controllers/b.ts'].map(file => ({ path: `src/${file}`, language: 'typescript' })),
			...Array.from({ length: 12 }, (_, index) => ({ path: `src/lib/file-${index}.ts`, language: 'typescript' })),
			...['one', 'two', 'three'].map(name => ({ path: `test/${name}.test.ts`, language: 'typescript' })),
			...['sink', 's1', 's2', 's3', 'err'].map(name => ({ path: `src/lib/${name}.ts`, language: 'typescript' })),
		];
		const report = detectPatterns({
			files,
			types: [
				{ path: 'src/lib/sink.ts', name: 'Sink', kind: 'interface_declaration', signature: 'interface Sink' },
				{ path: 'src/lib/s1.ts', name: 'FileSink', kind: 'class_declaration', signature: 'class FileSink implements Sink' },
				{ path: 'src/lib/s2.ts', name: 'HttpSink', kind: 'class_declaration', signature: 'class HttpSink implements Sink' },
				{ path: 'src/lib/s3.ts', name: 'MemorySink', kind: 'class_declaration', signature: 'class MemorySink implements Sink' },
				{ path: 'src/lib/err.ts', name: 'MyError', kind: 'class_declaration', signature: 'class MyError extends Error' },
			],
			imports: [
				...['a', 'b', 'c'].map(name => ({ path: `src/${name}.service.ts`, imported: '@nestjs/common' })),
				{ path: 'src/models/a.ts', imported: 'typeorm' },
				{ path: 'src/models/b.ts', imported: 'typeorm' },
			],
		});
		assert.ok(report.lines.length <= 3);
		const text = report.lines.join('\n');
		assert.match(text, /service layer \(5/);
		assert.match(text, /dependency injection \(NestJS, 3/);
		assert.match(text, /ORM models \(TypeORM, 2/);
		assert.match(text, /Sink \(3 impls\)/);
		assert.ok(!/MyError|Error/.test(text), 'a class extending Error is not a pattern');
		assert.match(text, /MVC folders/);
		assert.match(text, /kebab-case file names/);
		assert.match(text, /3 \*\.test files in test\//);
	});

	it('says nothing for an ordinary small repository', () => {
		const report = detectPatterns({
			files: ['src/main.ts', 'src/util.ts', 'src/server.ts', 'README.md'].map(file => ({ path: file })),
			types: [{ path: 'src/server.ts', name: 'Server', kind: 'class_declaration', signature: 'class Server' }],
		});
		assert.deepEqual(report.lines, []);
	});

	it('reads the index: architecture() carries pattern lines and the repo map prints them', async () => {
		await withWorkspace(async ws => {
			for (const name of ['user', 'order', 'product']) {
				await ws.index(`src/repositories/${name}.repository.ts`, `export class ${name[0].toUpperCase()}${name.slice(1)}Repository {\n  find() { return 1; }\n}\n`);
			}
			for (const name of ['a', 'b']) {
				await ws.index(`src/${name}.ts`, `import { Injectable } from '@nestjs/common';\n@Injectable()\nexport class ${name.toUpperCase()} {}\n`);
			}
			const info = ws.store.intel.architecture();
			assert.ok(info.patterns && info.patterns.length <= 3, JSON.stringify(info.patterns));
			assert.match(info.patterns.join('\n'), /repository \(3 files\)/);
			assert.match(formatArchitecture(info), /dependency injection \(NestJS, 2/);
			const map = buildRepoMap({
				directories: [], files: ['src/a.ts', 'src/b.ts'], manifests: [], lockfiles: [],
				graph: { modules: [{ name: 'src', fileCount: 5 }], moduleEdges: [], entrypoints: [], hubs: [], cycles: [], patterns: info.patterns },
			});
			assert.match(map, /- Patterns: .*repository \(3 files\)/);
		});
	});

	it('builds a repo map from paths alone when no index exists, and a plain tree stays unchanged', () => {
		const map = buildRepoMap({ directories: [], files: ['src/user.repository.ts', 'src/order.repository.ts', 'src/cart.repository.ts', 'src/main.ts'], manifests: [], lockfiles: [] });
		assert.match(map, /Patterns: repository \(3 files\)/);
		const plain = buildRepoMap({ directories: [], files: ['src/main.ts', 'src/util.ts'], manifests: [], lockfiles: [] });
		assert.ok(!plain.includes('Patterns:'));
	});
});

describe('quality (4.6.F2)', () => {
	it('strips comments and string contents but keeps line structure', () => {
		const source = 'const a = "if (x) { while }"; // for if\n/* case\n catch */ let b = `x ${y} if`;\n';
		const stripped = stripNonCode(source, 'typescript');
		assert.equal(stripped.length, source.length);
		assert.equal(stripped.split('\n').length, source.split('\n').length);
		assert.ok(!/\b(?:if|while|for|case|catch)\b/.test(stripped), stripped);
		assert.match(stripNonCode('x = 1  # if for while\ndoc = """if\nwhile"""\n', 'python'), /x = 1\s+\n/);
	});

	it('does not fire on a normal 40-line function, a short file, or a many-import barrel', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/normal.ts', fn('normal', 36));
			const exports = Array.from({ length: 40 }, (_, index) => `export * from './part${index}';`).join('\n');
			await ws.index('src/index.ts', exports);
			const report = await checkQuality({ reader: ws.store.intel, root: ws.root }, { paths: ['src'] });
			assert.deepEqual(report.findings, [], JSON.stringify(report.findings));
			assert.match(formatQuality(report, 'src'), /Nothing is over a threshold/);
		});
	});

	it('flags length, parameters, complexity, nesting, class size and file size with file:line and a suggestion', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/long.ts', fn('longOne', FUNCTION_CODE_LINES + 20));
			await ws.index('src/params.ts', 'export function many(a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: string): number {\n  return a + b + c + d + e + f + g + h.length;\n}\n');
			const branches = Array.from({ length: 18 }, (_, index) => `  if (x === ${index}) { return ${index}; }`).join('\n');
			await ws.index('src/branchy.ts', `export function branchy(x: number): number {\n${branches}\n  return -1;\n}\n`);
			await ws.index('src/deep.ts', [
				'export function deep(a: number[]): number {',
				'  let n = 0;',
				'  for (const x of a) {',
				'    if (x > 0) {',
				'      for (const y of a) {',
				'        if (y > x) {',
				'          while (n < y) {',
				'            n++;',
				'          }',
				'        }',
				'      }',
				'    }',
				'  }',
				'  return n;',
				'}',
			].join('\n'));
			const methods = Array.from({ length: 24 }, (_, index) => `  m${index}(): number { return ${index}; }`).join('\n');
			await ws.index('src/big-class.ts', `export class Big {\n${methods}\n}\n`);
			const report = await checkQuality({ reader: ws.store.intel, root: ws.root }, { paths: ['src'], limit: 50 });
			const metrics = new Map(report.findings.map(finding => [`${path.basename(finding.path)}:${finding.metric}`, finding] as const));
			assert.ok(metrics.has('long.ts:function-length'), JSON.stringify(report.findings));
			assert.equal(metrics.get('params.ts:parameters')?.value, 8);
			assert.ok(metrics.has('branchy.ts:complexity'));
			assert.equal(metrics.get('branchy.ts:complexity')?.value, 19);
			assert.equal(metrics.get('deep.ts:nesting')?.value, 5);
			assert.equal(metrics.get('big-class.ts:class-methods')?.value, 24);
			const long = metrics.get('long.ts:function-length');
			assert.equal(long?.line, 1);
			assert.match(long?.suggestion ?? '', /split by responsibility/);
			const text = formatQuality(report, 'src');
			assert.match(text, /src\/long\.ts:1/);
			assert.match(text, /limit 60/);
		});
	});

	it('flags an oversized file with its largest functions and ignores generated, test and declaration files', async () => {
		await withWorkspace(async ws => {
			const parts = Array.from({ length: 14 }, (_, index) => fn(`part${index}`, 50)).join('\n');
			await ws.index('src/huge.ts', parts);
			await ws.index('src/huge.test.ts', parts);
			await ws.index('src/huge.generated.ts', parts);
			await ws.index('src/header.ts', `// @generated by protoc\n${parts}`);
			await ws.index('src/huge.d.ts', 'declare const x: number;\n');
			await ws.index('vendor/lib.ts', parts);
			const report = await checkQuality({ reader: ws.store.intel, root: ws.root }, { paths: ['.'], limit: 50 });
			const files = new Set(report.findings.map(finding => finding.path));
			assert.deepEqual([...files], ['src/huge.ts']);
			const fileFinding = report.findings.find(finding => finding.metric === 'file-lines');
			assert.ok(fileFinding);
			assert.match(fileFinding.suggestion, /Largest: part\d+ \(5\d\)/);
		});
	});

	it('measures Python by indentation and counts keywords only in code', () => {
		const source = [
			'def process(self, items, verbose=False):',
			'    """if for while in a docstring"""',
			'    total = 0',
			'    for item in items:',
			'        if item and verbose:',
			'            for sub in item:',
			'                if sub:',
			'                    total += 1',
			"    text = 'if while'",
			'    return total',
		].join('\n');
		const metrics = measureFile('app/proc.py', source, 'python', [{ name: 'process', kind: 'function_definition', startLine: 1, endLine: 10 }]);
		const process = metrics.functions[0];
		assert.equal(process.parameters, 2, 'self is not a parameter');
		assert.equal(process.nesting, 4);
		assert.equal(process.complexity, 1 + 4 + 1, 'for, if, and, for, if');
	});

	it('does not count ternaries inside types, optional chaining or object keys as decisions', () => {
		const source = 'export function f(a?: number, b?: { c?: string }): string {\n  return b?.c ?? "x";\n}\n';
		const metrics = measureFile('src/f.ts', source, 'typescript', [{ name: 'f', kind: 'function_declaration', startLine: 1, endLine: 3 }]);
		assert.equal(metrics.functions[0].complexity, 2, 'one ?? only');
		assert.equal(metrics.functions[0].parameters, 2);
	});

	it('compares with the earlier measurement and reports only what an edit made worse', async () => {
		await withWorkspace(async ws => {
			const ctx = { reader: ws.store.intel, root: ws.root, baseline: new QualityBaseline() };
			await ws.index('src/a.ts', fn('legacy', 75));
			const first = await checkQuality(ctx, { paths: ['src/a.ts'] });
			assert.equal(first.findings.length, 1);
			assert.equal(first.findings[0].metric, 'function-length');
			const firstValue = first.findings[0].value;
			// No change: the old finding is not the edit's fault.
			const again = await checkQuality(ctx, { paths: ['src/a.ts'] });
			assert.deepEqual(again.findings, []);
			assert.equal(again.filesCompared, 1);
			// An edit that touches another function, leaves the long one alone: nothing worse.
			await ws.index('src/a.ts', `${fn('legacy', 75)}\nexport function tiny(): number { return 1; }\n`);
			assert.deepEqual((await checkQuality(ctx, { paths: ['src/a.ts'] })).findings, []);
			// An edit that makes the long function longer.
			await ws.index('src/a.ts', fn('legacy', 110));
			const worse = await checkQuality(ctx, { paths: ['src/a.ts'] });
			assert.equal(worse.findings.length, 1);
			assert.equal(worse.findings[0].before, firstValue);
			assert.ok(worse.findings[0].value > firstValue);
			assert.match(formatQuality(worse, 'src/a.ts'), /was \d+/);
			// A new long function is reported as new.
			await ws.index('src/a.ts', `${fn('legacy', 75)}\n${fn('fresh', 90)}`);
			const added = await checkQuality({ ...ctx, baseline: ctx.baseline }, { paths: ['src/a.ts'] });
			assert.ok(added.findings.some(finding => finding.symbol === 'fresh' && finding.introduced));
			assert.ok(!added.findings.some(finding => finding.symbol === 'legacy'));
			// Cleaning up reports nothing.
			await ws.index('src/a.ts', fn('legacy', 30));
			assert.deepEqual((await checkQuality(ctx, { paths: ['src/a.ts'] })).findings, []);
		});
	});

	it('measures an edit that the index has not seen yet, and a brand new file', async () => {
		await withWorkspace(async ws => {
			const ctx = { reader: ws.store.intel, root: ws.root, baseline: new QualityBaseline() };
			await ws.index('src/a.ts', fn('ok', 20));
			await checkQuality(ctx, { paths: ['src/a.ts'] });
			await ws.write('src/a.ts', fn('ok', 90));
			await ws.write('src/new.ts', fn('created', 95));
			const report = await checkQuality(ctx, { paths: ['src/a.ts', 'src/new.ts'] });
			assert.deepEqual(report.findings.map(finding => finding.path).sort(), ['src/a.ts', 'src/new.ts']);
		});
	});

	it('the finish gate stays quiet for files it never measured unless they are far over the limit', async () => {
		await withWorkspace(async ws => {
			const ctx = { reader: ws.store.intel, root: ws.root, baseline: new QualityBaseline() };
			await ws.index('src/old.ts', fn('older', 75));
			assert.deepEqual((await qualityGate(ctx, ['src/old.ts'])).findings, []);
			await ws.index('src/awful.ts', fn('awful', 200));
			const gate = await qualityGate(ctx, ['src/awful.ts']);
			assert.equal(gate.findings.length, 1);
			assert.equal(gate.findings[0].severity, 'high');
		});
	});
});

describe('docs sync (4.12.F2)', () => {
	it('normalizes route styles so a docs path matches a code route', () => {
		assert.equal(normalizeRoute('/users/:id'), '/users/{}');
		assert.equal(normalizeRoute('/users/{user_id}/'), '/users/{}');
		assert.equal(normalizeRoute('/users/<int:id>'), '/users/{}');
		const docs = indexDocs([{ path: 'docs/api.md', text: 'Call `GET /api/v1/users/{id}` to fetch one.' }]);
		assert.equal(routeMentions(docs, '/users/:id').length, 1);
		assert.equal(routeMentions(docs, '/orders').length, 0);
	});

	it('counts ambiguous names only when written as code', () => {
		const docs = indexDocs([{ path: 'README.md', text: 'Run the tool. To get started call `get()` or use createWidgetFactory.\n' }]);
		assert.equal(symbolMentions(docs, 'run').length, 0, 'prose "Run" is not a mention');
		assert.equal(symbolMentions(docs, 'get').length, 1, 'code span counts');
		assert.equal(symbolMentions(docs, 'createWidgetFactory').length, 1);
	});

	it('finds docs that still name a removed, renamed or re-routed public item and new items nothing documents', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/api.ts', [
				'export function fetchOrders(id: string): string { return id; }',
				'export function legacyExport(id: string): string { return id; }',
				'export function documentedHelper(id: string): string { return id; }',
				'export function anotherDocumented(id: string): string { return id; }',
				'export function thirdDocumented(id: string): string { return id; }',
			].join('\n'));
			await ws.index('server/routes.py', [
				'from fastapi import APIRouter',
				'router = APIRouter()',
				'',
				"@router.get('/orders/{order_id}')",
				'def get_order(order_id: str):',
				'    return order_id',
				'',
				"@router.get('/health')",
				'def health():',
				'    return 1',
			].join('\n'));
			await ws.index('README.md', [
				'# Project',
				'Use `fetchOrders`, `legacyExport`, `documentedHelper`, `anotherDocumented` and `thirdDocumented`.',
				'',
				'## HTTP',
				'`GET /orders/{order_id}` returns one order. `GET /health` is the liveness probe.',
			].join('\n'));
			await ws.index('CHANGELOG.md', 'Removed `legacyExport` once. See `GET /orders/{order_id}`.\n');
			const before = captureApiSnapshot(ws.store.intel);
			assert.ok(before.symbols.get('src/api.ts')?.some(item => item.name === 'fetchOrders'));
			assert.ok(before.routes.get('server/routes.py')?.length === 2);

			// The edit: rename fetchOrders, delete legacyExport, add two new public items, rename a route.
			await ws.index('src/api.ts', [
				'export function loadOrders(id: string): string { return id; }',
				'export function documentedHelper(id: string): string { return id; }',
				'export function anotherDocumented(id: string): string { return id; }',
				'export function thirdDocumented(id: string): string { return id; }',
				'export function brandNewFeatureEntry(id: string): string { return id; }',
			].join('\n'));
			await ws.index('server/routes.py', [
				'from fastapi import APIRouter',
				'router = APIRouter()',
				'',
				"@router.get('/orders/by-id/{order_id}')",
				'def get_order(order_id: str):',
				'    return order_id',
				'',
				"@router.get('/health')",
				'def health():',
				'    return 1',
				'',
				"@router.post('/orders/import')",
				'def import_orders():',
				'    return 1',
			].join('\n'));
			const report = checkDocsSync({ intel: ws.store.intel, root: ws.root, before }, ['src/api.ts', 'server/routes.py']);
			assert.equal(report.basis, 'compared');
			const stale = report.stale.map(item => `${item.kind}:${item.name}:${item.change}${item.newName ? `>${item.newName}` : ''}`);
			assert.ok(stale.includes('symbol:fetchOrders:renamed>loadOrders'), stale.join('|'));
			assert.ok(stale.includes('symbol:legacyExport:removed'), stale.join('|'));
			assert.ok(stale.some(item => item.startsWith('route:GET /orders/{order_id}:renamed')), stale.join('|'));
			const first = report.stale.find(item => item.name === 'fetchOrders');
			assert.equal(first?.docs[0].path, 'README.md');
			assert.ok(report.stale.every(item => item.docs.every(doc => !/CHANGELOG/.test(doc.path))), 'changelogs are history, not docs');
			const undocumented = report.undocumented.map(item => item.name);
			assert.ok(undocumented.includes('brandNewFeatureEntry'));
			assert.ok(undocumented.some(name => name.includes('/orders/import')));
			assert.ok(!undocumented.includes('documentedHelper'));
			const text = formatDocsSync(report);
			assert.match(text, /renamed to loadOrders/);
			assert.match(text, /README\.md:2/);
		});
	});

	it('does not flag undocumented items when the docs never describe the API, and says what it cannot know', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/api.ts', 'export function fetchThings(): number { return 1; }\nexport function otherThings(): number { return 2; }\n');
			await ws.index('README.md', '# Project\nA small tool. Install it and run it.\n');
			const report = checkDocsSync({ intel: ws.store.intel, root: ws.root }, ['src/api.ts']);
			assert.equal(report.basis, 'current-only');
			assert.deepEqual(report.undocumented, []);
			assert.match(report.notes.join(' '), /No earlier snapshot/);
			const none = checkDocsSync({ intel: ws.store.intel, root: ws.root, docs: [] }, ['src/api.ts']);
			assert.match(none.notes.join(' '), /nothing to keep in sync/);
		});
	});

	it('a symbol that moved to another file is not reported as removed', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/a.ts', 'export function movedAround(): number { return 1; }\n');
			await ws.index('README.md', 'See `movedAround`, `x`.\n');
			const before = captureApiSnapshot(ws.store.intel);
			await ws.index('src/a.ts', 'export const unrelated = 1;\n');
			await ws.index('src/b.ts', 'export function movedAround(): number { return 1; }\n');
			const report = checkDocsSync({ intel: ws.store.intel, root: ws.root, before }, ['src/a.ts', 'src/b.ts']);
			assert.deepEqual(report.stale, []);
		});
	});

	it('diffs two snapshots: pairs a rename by signature shape', () => {
		const symbol = (name: string, signature: string) => ({ name, kind: 'function', signature, line: 1 });
		const empty = { capturedAt: 0, routes: new Map() };
		const diff = diffApi(
			{ ...empty, symbols: new Map([['a.ts', [symbol('oldName', 'function oldName(a: string): number'), symbol('keep', 'function keep()')]]]) },
			{ ...empty, symbols: new Map([['a.ts', [symbol('newName', 'function newName(a: string): number'), symbol('keep', 'function keep()'), symbol('extra', 'function extra(x: A, y: B)')]]]) },
			['a.ts'],
		);
		assert.equal(diff.removedSymbols[0].renamedTo, 'newName');
		assert.deepEqual(diff.addedSymbols.map(item => item.name).sort(), ['extra', 'newName']);
	});
});

describe('refactor signals (local half of 4.9.B1)', () => {
	it('finds duplicates, hubs, oversized files and conservative dead exports', async () => {
		await withWorkspace(async ws => {
			const dupe = fn('same', 30);
			await ws.index('src/copy-a.ts', dupe);
			await ws.index('src/copy-b.ts', dupe);
			await ws.index('src/tiny-a.ts', 'export const x = 1;\n');
			await ws.index('src/tiny-b.ts', 'export const x = 1;\n');
			await ws.index('src/util.ts', [
				'export function used(): number { return 1; }',
				'export function legacy(): number { return 2; }',
				'export class Orphan { run(): number { return 3; } }',
				'export function onlyTested(): number { return 4; }',
				'export function recursiveOnly(n: number): number { return n > 0 ? recursiveOnly(n - 1) : 0; }',
			].join('\n'));
			await ws.index('src/main.ts', "import { used } from './util';\nexport const answer = used();\n");
			await ws.index('src/util.test.ts', "import { onlyTested } from './util';\nonlyTested();\n");
			// A barrel with no importers is the public API; what it re-exports is not dead.
			await ws.index('src/public/index.ts', "export * from './surface';\n");
			await ws.index('src/public/surface.ts', 'export function publishedApi(): number { return 1; }\n');
			await ws.index('src/consumer.ts', "import { publishedApi } from './public/surface';\nexport const p = publishedApi;\n");
			// Framework files are loaded by convention.
			await ws.index('app/page.tsx', "import { used } from '../src/util';\nexport function Page() { return used(); }\nexport const dynamic = 'force-dynamic';\n");
			// A big file.
			await ws.index('src/big.ts', fn('giant', 2800));
			// A hub imported by 21 files, and a file importing 26 modules.
			await ws.index('src/hub.ts', 'export const hub = 1;\n');
			for (let index = 0; index < 21; index++) {
				await ws.index(`src/user${index}.ts`, `import { hub } from './hub';\nexport const v${index} = hub;\n`);
			}
			for (let index = 0; index < 26; index++) {
				await ws.index(`src/dep${index}.ts`, `export const d${index} = ${index};\n`);
			}
			await ws.index('src/greedy.ts', `${Array.from({ length: 26 }, (_, index) => `import { d${index} } from './dep${index}';`).join('\n')}\nexport const sum = d0;\n`);
			ws.store.reresolveImports();

			const signals = localRefactorSignals(ws.store.intel, 20, { root: ws.root });
			assert.equal(signals.exists, true);
			assert.deepEqual(signals.duplicates.map(group => group.paths), [['src/copy-a.ts', 'src/copy-b.ts']], 'tiny boilerplate files are not duplicates');
			assert.equal(signals.high_fan_in[0].path, 'src/hub.ts');
			assert.equal(signals.high_fan_in[0].importers, 21);
			assert.equal(signals.high_fan_out[0].path, 'src/greedy.ts');
			assert.equal(signals.large_files[0].path, 'src/big.ts');
			const dead = signals.dead_exports.map(item => `${item.path}#${item.symbol}`);
			assert.ok(dead.includes('src/util.ts#legacy'), dead.join('|'));
			assert.ok(dead.includes('src/util.ts#Orphan'), dead.join('|'));
			assert.ok(dead.includes('src/util.ts#recursiveOnly'), dead.join('|'));
			assert.ok(!dead.includes('src/util.ts#used'), 'used is used');
			assert.ok(!dead.includes('src/util.ts#onlyTested'), 'a test reference keeps it alive');
			assert.ok(!dead.some(item => item.startsWith('src/public/')), 'a barrel and its public surface are not dead');
			assert.ok(!dead.some(item => item.startsWith('app/') || item.startsWith('src/main.ts')), dead.join('|'));
			const text = formatRefactorSignals(signals);
			assert.match(text, /src\/copy-a\.ts == src\/copy-b\.ts/);
			assert.match(text, /src\/util\.ts:\d+  legacy/);
		});
	});

	it('does not call nested declarations or types used inside their own file dead', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/shapes.ts', [
				'export interface Options { retries: number }',
				'export type Mode = "fast" | "slow";',
				'export function run(options: Options, mode: Mode): number {',
				'  const helper = () => options.retries;',
				'  return mode === "fast" ? helper() : 0;',
				'}',
				'export function trulyDead(): number { return 0; }',
			].join('\n'));
			await ws.index('src/main.ts', "import { run } from './shapes';\nexport const out = run({ retries: 1 }, 'fast');\n");
			const dead = localRefactorSignals(ws.store.intel, 20, { root: ws.root }).dead_exports.map(item => item.symbol);
			assert.deepEqual(dead, ['trulyDead']);
			// Without the workspace root the signal is index-only and leaves type declarations out.
			const indexOnly = localRefactorSignals(ws.store.intel).dead_exports.map(item => item.symbol);
			assert.ok(!indexOnly.includes('Options') && !indexOnly.includes('Mode'));
		});
	});

	it('reports an empty index plainly and a clean repository as clean', async () => {
		await withWorkspace(async ws => {
			assert.equal(localRefactorSignals(ws.store.intel, 20, { root: ws.root }).exists, false);
			assert.match(formatRefactorSignals(localRefactorSignals(ws.store.intel, 20, { root: ws.root })), /empty/);
			await ws.index('src/main.ts', 'export const a = 1;\n');
			const signals = localRefactorSignals(ws.store.intel, 20, { root: ws.root });
			assert.match(formatRefactorSignals(signals), /Nothing stands out/);
		});
	});

	it('does not call an export dead when two files export the same name', async () => {
		await withWorkspace(async ws => {
			await ws.index('src/a.ts', 'export function shared(): number { return 1; }\n');
			await ws.index('src/b.ts', 'export function shared(): number { return 2; }\n');
			await ws.index('src/main.ts', "import { shared } from './a';\nexport const v = shared();\n");
			await ws.index('src/other.ts', "import { shared } from './b';\nexport const w = 1;\n");
			assert.deepEqual(localRefactorSignals(ws.store.intel, 20, { root: ws.root }).dead_exports, []);
		});
	});
});
