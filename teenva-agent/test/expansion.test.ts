import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	CodeIndexStore,
	buildPathCatalog,
	classifyTest,
	collapseHits,
	composeParentBody,
	demoteRelated,
	configureEmbedder,
	conventionCandidates,
	ensureTreeSitter,
	parseHeritage,
	type CodeIndexHit,
} from '../src/code-index/index.ts';

configureEmbedder({ enabled: false });

function hit(overrides: Partial<CodeIndexHit> & Pick<CodeIndexHit, 'path' | 'startLine'>): CodeIndexHit {
	return { symbol: 's', text: 't', lane: 'fts', score: 1, ...overrides };
}

function withStore<T>(body: (store: CodeIndexStore, root: string) => Promise<T> | T): Promise<T> {
	const root = mkdtempSync(path.join(tmpdir(), 'teenva-expansion-'));
	const store = CodeIndexStore.openWorkspace(root);
	return Promise.resolve(body(store, root)).finally(() => {
		store.close();
		rmSync(root, { recursive: true, force: true });
	});
}

async function addFile(store: CodeIndexStore, root: string, relative: string, content: string): Promise<void> {
	mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
	writeFileSync(path.join(root, relative), content);
	await store.upsertFileAsync(relative, content);
}

describe('demoteRelated', () => {
	const retrieved = (name: string, score: number) => hit({ path: `${name}.ts`, startLine: 1, score, lane: 'fts' });
	const related = (name: string, score: number) => hit({ path: `${name}.ts`, startLine: 1, score, lane: 'related' });

	it('keeps a neighbour of the top hit below the answers at ranks 3 to 6', () => {
		const input = [
			retrieved('a', 0.030),
			related('near-a', 0.0225), // 0.75 x the top hit: above ranks 3 to 6
			retrieved('b', 0.025),
			retrieved('c', 0.020),
			retrieved('d', 0.019),
			retrieved('e', 0.018),
			retrieved('f', 0.017),
		];
		const out = demoteRelated(input);
		assert.deepEqual(out.map(item => item.path), ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'near-a.ts']);
		assert.ok(out[out.length - 1].score < 0.017);
	});

	it('lets neighbours fill the tail after the protected retrieved hits, in their own order', () => {
		const input = [
			retrieved('a', 0.030), retrieved('b', 0.025), retrieved('c', 0.020), retrieved('d', 0.015),
			related('r1', 0.026), related('r2', 0.012),
		];
		const out = demoteRelated(input, 2);
		assert.deepEqual(out.slice(0, 2).map(item => item.path), ['a.ts', 'b.ts'], 'the protected slots are retrieved hits');
		assert.ok(out.findIndex(item => item.path === 'r1.ts') < out.findIndex(item => item.path === 'r2.ts'), 'relative order of neighbours is kept');
		assert.ok(out.find(item => item.path === 'r1.ts')!.score < 0.025);
	});

	it('changes nothing without neighbours or when they already rank low', () => {
		const plain = [retrieved('a', 3), retrieved('b', 2)];
		assert.deepEqual(demoteRelated(plain), plain);
		const low = [retrieved('a', 3), retrieved('b', 2), related('r', 1)];
		assert.deepEqual(demoteRelated(low), low);
		assert.deepEqual(demoteRelated([]), []);
		const onlyRelated = [related('r', 1)];
		assert.deepEqual(demoteRelated(onlyRelated), onlyRelated);
	});

	it('does not modify its input', () => {
		const input = [retrieved('a', 0.03), related('r', 0.0225), retrieved('b', 0.02)];
		const copy = JSON.stringify(input);
		demoteRelated(input);
		assert.equal(JSON.stringify(input), copy);
	});
});

describe('collapseHits (3.11.F2)', () => {
	it('keeps the parent whose span contains its children and unions their lanes and best score', () => {
		const result = collapseHits([
			hit({ path: 'a.ts', startLine: 12, endLine: 20, symbol: 'child', lane: 'fts', score: 5 }),
			hit({ path: 'a.ts', startLine: 10, endLine: 40, symbol: 'Parent', lane: 'parent', score: 3, text: 'whole parent' }),
			hit({ path: 'a.ts', startLine: 14, symbol: 'child', lane: 'symbol', score: 4 }),
		]);
		assert.equal(result.length, 1);
		assert.equal(result[0].symbol, 'Parent');
		assert.equal(result[0].lane, 'parent');
		assert.equal(result[0].text, 'whole parent');
		assert.equal(result[0].score, 5, 'best score of the group is kept');
		assert.deepEqual(result[0].lanes, ['parent', 'fts', 'symbol']);
		assert.equal(result[0].startLine, 10);
		assert.equal(result[0].endLine, 40);
		assert.equal(result[0].merged, 3);
	});

	it('merges partially overlapping spans by stitching their texts line for line', () => {
		const result = collapseHits([
			hit({ path: 'w.ts', startLine: 1, endLine: 3, text: 'l1\nl2\nl3', score: 2, lane: 'fts' }),
			hit({ path: 'w.ts', startLine: 3, endLine: 5, text: 'l3\nl4\nl5', score: 3, lane: 'neural' }),
			hit({ path: 'w.ts', startLine: 6, endLine: 7, text: 'l6\nl7', score: 1, lane: 'hash' }),
		]);
		assert.equal(result.length, 1, 'overlap and adjacency collapse into one span');
		assert.equal(result[0].startLine, 1);
		assert.equal(result[0].endLine, 7);
		assert.equal(result[0].text, 'l1\nl2\nl3\nl4\nl5\nl6\nl7');
		assert.equal(result[0].score, 3);
		assert.equal(result[0].lane, 'neural');
		assert.deepEqual(new Set(result[0].lanes), new Set(['neural', 'fts', 'hash']));
	});

	it('does not merge distant spans or spans in different files, and keeps a point hit that lies outside every span', () => {
		const result = collapseHits([
			hit({ path: 'a.ts', startLine: 1, endLine: 5, score: 4 }),
			hit({ path: 'a.ts', startLine: 50, endLine: 60, score: 3 }),
			hit({ path: 'b.ts', startLine: 2, endLine: 4, score: 2 }),
			hit({ path: 'a.ts', startLine: 30, score: 1 }),
		]);
		assert.equal(result.length, 4);
		assert.deepEqual(result.map(item => item.score), [4, 3, 2, 1]);
	});

	it('treats a hit without endLine as a point, or resolves its end from the caller', () => {
		const hits = [
			hit({ path: 'a.ts', startLine: 10, endLine: 30, symbol: 'outer', score: 2 }),
			hit({ path: 'a.ts', startLine: 20, symbol: 'inner', score: 1 }),
			hit({ path: 'a.ts', startLine: 31, symbol: 'after', score: 1 }),
		];
		assert.equal(collapseHits(hits).length, 2, 'point at 20 is inside 10-30; point at 31 is separate');
		const resolved = collapseHits(hits, { resolveEnd: item => (item.symbol === 'after' ? 35 : undefined) });
		assert.equal(resolved.length, 2);
		assert.equal(resolved.find(item => item.symbol === 'after')?.endLine, 35);
	});

	it('caps hits per file at 3 by default, keeps the best, and honours maxHits', () => {
		const many = Array.from({ length: 6 }, (_, index) => hit({ path: 'busy.ts', startLine: index * 100 + 1, endLine: index * 100 + 5, score: 10 - index, symbol: `f${index}` }));
		const other = hit({ path: 'quiet.ts', startLine: 1, endLine: 2, score: 0.5 });
		const result = collapseHits([...many, other]);
		assert.deepEqual(result.filter(item => item.path === 'busy.ts').map(item => item.symbol), ['f0', 'f1', 'f2']);
		assert.ok(result.some(item => item.path === 'quiet.ts'));
		assert.equal(collapseHits([...many, other], { perFileCap: 1 }).filter(item => item.path === 'busy.ts').length, 1);
		assert.equal(collapseHits([...many, other], { perFileCap: 0 }).length, 7, 'zero means no cap');
		assert.equal(collapseHits([...many, other], { maxHits: 2 }).length, 2);
		assert.deepEqual(collapseHits([]), []);
	});
});

describe('parent bodies (3.10.F2)', () => {
	const small = [
		'export class Cart {',
		'  total(): number {',
		'    return this.items.length;',
		'  }',
		'  clear(): void {',
		'    this.items = [];',
		'  }',
		'}',
		'',
	].join('\n');

	it('returns the whole enclosing symbol with its span, without the 240 character cut', async () => {
		assert.equal(await ensureTreeSitter(), true);
		await withStore(async (store, root) => {
			await addFile(store, root, 'src/cart.ts', small);
			const seed = hit({ path: 'src/cart.ts', symbol: 'clear', startLine: 5, text: 'clear(): void {', lane: 'fts', score: 1 });
			const out = (store as unknown as { expandParents(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandParents([seed], 12);
			const parent = out.find(item => item.lane === 'parent');
			assert.ok(parent, 'a parent hit is added');
			assert.equal(parent.symbol, 'Cart');
			assert.equal(parent.startLine, 1);
			assert.equal(parent.endLine, 8);
			assert.ok(parent.text.includes('total(): number') && parent.text.includes('this.items = [];'), 'children bodies are inside the parent text');
			assert.equal(parent.text, small.split('\n').slice(0, 8).join('\n'));
			assert.match(parent.reason ?? '', /parent of clear/);
			assert.equal(out[0].endLine, 7, 'the seed hit gets its own endLine from the symbol range');
		});
	});

	it('uses the stored chunk when no source is on disk', async () => {
		await ensureTreeSitter();
		await withStore(async store => {
			await store.upsertFileAsync('src/cart.ts', small);
			const seed = hit({ path: 'src/cart.ts', symbol: 'clear', startLine: 5, score: 1 });
			const out = (store as unknown as { expandParents(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandParents([seed], 12);
			const parent = out.find(item => item.lane === 'parent');
			assert.ok(parent);
			assert.ok(parent.text.includes('total()') && parent.text.includes('clear()'));
		});
	});

	it('falls back to signature, the lines around the child, and sibling signatures when the parent is large', async () => {
		await ensureTreeSitter();
		const methods: string[] = [];
		for (let index = 0; index < 40; index++) {
			methods.push(
				`  method${index}(value: number): number {`,
				`    const doubled = value * ${index + 2};`,
				'    // filler to make the class long',
				`    return doubled + ${index};`,
				'  }',
			);
		}
		const big = ['export class Big extends Base {', ...methods, '}', ''].join('\n');
		const childLine = big.split('\n').findIndex(line => line.includes('method17(')) + 1;
		await withStore(async (store, root) => {
			await addFile(store, root, 'src/big.ts', big);
			const seed = hit({ path: 'src/big.ts', symbol: 'method17', startLine: childLine, text: 'method17', lane: 'fts', score: 1 });
			const out = (store as unknown as { expandParents(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandParents([seed], 12);
			const parent = out.find(item => item.lane === 'parent');
			assert.ok(parent);
			assert.equal(parent.endLine, 202, 'endLine is the real end of the class even though the text is a bounded view');
			const lines = parent.text.split('\n');
			assert.ok(lines.length < 120, `bounded view, got ${lines.length} lines`);
			assert.ok(lines[0].startsWith('class Big extends Base'), 'starts with the signature');
			assert.ok(parent.text.includes('const doubled = value * 19;'), 'the lines around the matched child are present');
			assert.match(parent.text, /lines omitted/);
			assert.match(parent.text, /other members of Big/);
			assert.ok(parent.text.includes(`method3(value: number): number`), 'sibling method signatures are listed');
			assert.ok(!parent.text.includes('method17(value: number): number\n'), 'the child is not repeated as a sibling');
		});
	});

	it('composeParentBody is pure and respects the line budget', () => {
		const sourceLines = Array.from({ length: 300 }, (_, index) => `line ${index + 1}`);
		const small = composeParentBody({
			parent: { name: 'P', kind: 'class', startLine: 10, endLine: 20, signature: 'class P' },
			sourceLines,
			siblings: [],
		});
		assert.equal(small.partial, false);
		assert.equal(small.text.split('\n').length, 11);
		const large = composeParentBody({
			parent: { name: 'P', kind: 'class', startLine: 1, endLine: 300, signature: 'class P' },
			child: { startLine: 150, endLine: 152 },
			sourceLines,
			siblings: [{ name: 'a', kind: 'method', startLine: 5, signature: 'a(): void' }],
			maxLines: 120,
		});
		assert.equal(large.partial, true);
		assert.ok(large.text.includes('line 150') && !large.text.includes('line 100\n'));
		assert.ok(large.text.includes('a(): void'));
	});
});

describe('convention related files (3.13.F2)', () => {
	const catalog = buildPathCatalog([
		'src/a.ts', 'src/a.test.ts', 'src/b.ts', 'src/__tests__/b.test.ts', 'src/index.ts',
		'src/user.service.ts', 'src/user.controller.ts', 'src/user.model.ts', 'src/orders.ts',
		'lib/util.py', 'tests/test_util.py', 'lib/other.py',
		'svc/store.go', 'svc/store_test.go',
		'pkg/mirror/m.ts', 'tests/pkg/mirror/m.spec.ts',
		'app/src/Foo.java', 'app/test/FooTest.java',
		'web/c.tsx', 'web/c.spec.tsx',
	]);
	const paths = (candidates: ReturnType<typeof conventionCandidates>, kind?: string) =>
		candidates.filter(item => !kind || item.kind === kind).map(item => item.path);

	it('classifies tests for ts, py, go and java names and test folders', () => {
		assert.deepEqual(classifyTest('src/a.test.ts'), { isTest: true, subject: 'a' });
		assert.deepEqual(classifyTest('src/a.spec.tsx'), { isTest: true, subject: 'a' });
		assert.deepEqual(classifyTest('t/test_util.py'), { isTest: true, subject: 'util' });
		assert.deepEqual(classifyTest('svc/store_test.go'), { isTest: true, subject: 'store' });
		assert.deepEqual(classifyTest('x/FooTest.java'), { isTest: true, subject: 'Foo' });
		assert.deepEqual(classifyTest('src/__tests__/b.ts'), { isTest: true, subject: 'b' });
		assert.equal(classifyTest('src/latest.ts').isTest, false);
		assert.equal(classifyTest('src/a.ts').isTest, false);
	});

	it('finds the test of a source file for ts, py, go, java and mirrored folders', () => {
		const test = (file: string) => paths(conventionCandidates(file, catalog), 'test');
		assert.deepEqual(test('src/a.ts'), ['src/a.test.ts']);
		assert.deepEqual(test('src/b.ts'), ['src/__tests__/b.test.ts']);
		assert.deepEqual(test('lib/util.py'), ['tests/test_util.py']);
		assert.deepEqual(test('svc/store.go'), ['svc/store_test.go']);
		assert.deepEqual(test('pkg/mirror/m.ts'), ['tests/pkg/mirror/m.spec.ts']);
		assert.deepEqual(test('app/src/Foo.java'), ['app/test/FooTest.java']);
		assert.deepEqual(test('web/c.tsx'), ['web/c.spec.tsx']);
		const first = conventionCandidates('src/a.ts', catalog)[0];
		assert.equal(first.reason, 'test of src/a.ts');
		assert.ok(first.weight < 0.75, 'below the first import hop');
	});

	it('finds the source file of a test', () => {
		const source = (file: string) => paths(conventionCandidates(file, catalog), 'source');
		assert.deepEqual(source('src/a.test.ts'), ['src/a.ts']);
		assert.deepEqual(source('src/__tests__/b.test.ts'), ['src/b.ts']);
		assert.deepEqual(source('tests/test_util.py'), ['lib/util.py']);
		assert.deepEqual(source('svc/store_test.go'), ['svc/store.go']);
		assert.deepEqual(source('tests/pkg/mirror/m.spec.ts'), ['pkg/mirror/m.ts']);
		assert.equal(conventionCandidates('src/a.test.ts', catalog)[0].reason, 'tested by src/a.test.ts');
	});

	it('finds the folder barrel and siblings that share the module name, and nothing for unrelated files', () => {
		const result = conventionCandidates('src/user.service.ts', catalog);
		assert.deepEqual(paths(result, 'sibling'), ['src/user.controller.ts', 'src/user.model.ts']);
		assert.deepEqual(paths(result, 'barrel'), ['src/index.ts']);
		assert.deepEqual(paths(conventionCandidates('src/orders.ts', catalog), 'sibling'), []);
		assert.deepEqual(paths(conventionCandidates('src/index.ts', catalog), 'barrel'), []);
	});

	it('expandRelated adds the test file of a hit behind the import hops, with a reason, and no git or process', async () => {
		await withStore(async (store, root) => {
			await addFile(store, root, 'src/a.ts', 'export function alpha() { return 1; }\n');
			await addFile(store, root, 'src/a.test.ts', "import { alpha } from './a';\nexport function testAlpha() { return alpha(); }\n");
			await addFile(store, root, 'src/b.ts', 'export function beta() { return 2; }\n');
			await addFile(store, root, 'src/__tests__/b.test.ts', 'export function testBeta() { return 2; }\n');
			await addFile(store, root, 'tests/test_util.py', 'def test_util():\n    return 1\n');
			await addFile(store, root, 'lib/util.py', 'def util():\n    return 1\n');
			const expand = (hits: CodeIndexHit[]) => (store as unknown as { expandRelated(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandRelated(hits, 12);

			const fromSource = expand([hit({ path: 'src/b.ts', symbol: 'beta', startLine: 1, lane: 'symbol', score: 1 })]);
			const testHit = fromSource.find(item => item.path === 'src/__tests__/b.test.ts');
			assert.ok(testHit, 'test file of a source hit is added');
			assert.equal(testHit.lane, 'related');
			assert.equal(testHit.reason, 'test of src/b.ts');
			assert.ok(testHit.score < 1 * 0.75 + 1e-9, 'scored below an import hop');

			const fromTest = expand([hit({ path: 'tests/test_util.py', symbol: 'test_util', startLine: 1, lane: 'symbol', score: 1 })]);
			assert.ok(fromTest.some(item => item.path === 'lib/util.py' && item.reason === 'tested by tests/test_util.py'));

			// a.test.ts imports a.ts: the import hop wins and the test is not duplicated.
			const viaImport = expand([hit({ path: 'src/a.ts', symbol: 'alpha', startLine: 1, lane: 'symbol', score: 1 })]);
			assert.ok(viaImport.some(item => item.path === 'src/a.test.ts' && /imports src\/a\.ts/.test(item.reason ?? '')));
			assert.ok(!viaImport.some(item => item.reason === 'test of src/a.ts'), 'the convention hit is not added for a file the import hop already returned');
		});
	});
});

describe('inheritance and call edges (3.4.F2)', () => {
	it('parses extends, implements, python, ruby, rust and colon heritage', () => {
		assert.deepEqual(parseHeritage('export class A<T> extends Base<T> implements I1, I2<X>'), { extends: ['Base'], implements: ['I1', 'I2'] });
		assert.deepEqual(parseHeritage('interface Repo extends Reader, Writer'), { extends: ['Reader', 'Writer'], implements: [] });
		assert.deepEqual(parseHeritage('class Foo<T extends Bar>'), { extends: [], implements: [] }, 'a generic constraint is not inheritance');
		assert.deepEqual(parseHeritage('class A(B, mixins.C, metaclass=M):'), { extends: ['B', 'C'], implements: [] });
		assert.deepEqual(parseHeritage('class Admin < User'), { extends: ['User'], implements: [] });
		assert.deepEqual(parseHeritage('impl<T> Display for Wrapper<T>', 'Wrapper'), { extends: [], implements: ['Display'] });
		assert.deepEqual(parseHeritage('public class Svc : BaseSvc, IDisposable'), { extends: ['BaseSvc', 'IDisposable'], implements: [] });
		assert.deepEqual(parseHeritage('class User(val id: Int) : Entity()'), { extends: ['Entity'], implements: [] });
		assert.deepEqual(parseHeritage('function foo(a, b)'), { extends: [], implements: [] });
		assert.deepEqual(parseHeritage(''), { extends: [], implements: [] });
	});

	it('expandRelated follows base classes, subclasses and implemented interfaces with reasons', async () => {
		assert.equal(await ensureTreeSitter(), true);
		await withStore(async (store, root) => {
			await addFile(store, root, 'src/shape.ts', 'export interface Shape {\n  area(): number;\n}\n');
			await addFile(store, root, 'src/base.ts', 'export class Base {\n  id = 1;\n}\n');
			await addFile(store, root, 'src/circle.ts', "import { Base } from './base';\nexport class Circle extends Base implements Shape {\n  area() { return 3; }\n}\n");
			await addFile(store, root, 'src/square.ts', "export class Square extends Base {\n  side = 2;\n}\n");
			const expand = (hits: CodeIndexHit[]) => (store as unknown as { expandRelated(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandRelated(hits, 12);

			// Isolated from import hops: square.ts imports nothing, so base.ts only appears through inheritance.
			const up = expand([hit({ path: 'src/square.ts', symbol: 'Square', startLine: 1, lane: 'symbol', score: 1 })]);
			const base = up.find(item => item.path === 'src/base.ts');
			assert.ok(base, 'base class file is added');
			assert.equal(base.symbol, 'Base');
			assert.match(base.reason ?? '', /base class of Square/);
			assert.equal(base.lane, 'related');

			const down = expand([hit({ path: 'src/base.ts', symbol: 'Base', startLine: 1, lane: 'symbol', score: 1 })]);
			const subclasses = down.filter(item => /subclass of Base/.test(item.reason ?? '')).map(item => item.path).sort();
			assert.ok(subclasses.includes('src/square.ts'), `subclasses found: ${subclasses.join(',')}`);

			const iface = expand([hit({ path: 'src/circle.ts', symbol: 'Circle', startLine: 2, lane: 'symbol', score: 1 })]);
			assert.ok(iface.some(item => item.path === 'src/shape.ts' && /interface implemented by Circle/.test(item.reason ?? '')));

			const related = store.relatedFiles('Base', 12);
			assert.ok(related.some(item => item.path === 'src/square.ts' && /subclass of Base/.test(item.reason ?? '')), 'relatedFiles exposes inheritance neighbors');
		});
	});

	it('reads inheritance from the regex extractor too (python, no tree-sitter symbol ranges needed)', async () => {
		await withStore(async store => {
			store.upsertFile('models/base.py', 'class Model:\n    pass\n');
			store.upsertFile('models/user.py', 'class User(Model):\n    pass\n');
			const expand = (hits: CodeIndexHit[]) => (store as unknown as { expandRelated(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandRelated(hits, 12);
			const up = expand([hit({ path: 'models/user.py', symbol: 'User', startLine: 1, lane: 'symbol', score: 1 })]);
			assert.ok(up.some(item => item.path === 'models/base.py' && /base class of User/.test(item.reason ?? '')));
		});
	});

	it('expandRelated follows callees and callers into other files', async () => {
		assert.equal(await ensureTreeSitter(), true);
		await withStore(async (store, root) => {
			await addFile(store, root, 'src/pricing.ts', 'export function computePrice(qty: number) {\n  return qty * 3;\n}\n');
			await addFile(store, root, 'src/checkout.ts', "import { computePrice } from './pricing';\nexport function checkout(qty: number) {\n  return computePrice(qty) + 1;\n}\n");
			await addFile(store, root, 'src/report.ts', "import { checkout } from './checkout';\nexport function report() {\n  return checkout(2);\n}\n");
			// Remove import edges so only call edges can connect these files.
			(store as unknown as { db: { exec(sql: string): void } }).db.exec('DELETE FROM imports');
			const expand = (hits: CodeIndexHit[]) => (store as unknown as { expandRelated(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandRelated(hits, 12);
			const out = expand([hit({ path: 'src/checkout.ts', symbol: 'checkout', startLine: 2, lane: 'symbol', score: 1 })]);
			const callee = out.find(item => item.path === 'src/pricing.ts');
			const caller = out.find(item => item.path === 'src/report.ts');
			assert.ok(callee, 'callee definition file is added');
			assert.equal(callee.symbol, 'computePrice');
			assert.match(callee.reason ?? '', /called by checkout/);
			assert.ok(caller, 'caller file is added');
			assert.equal(caller.symbol, 'report');
			assert.match(caller.reason ?? '', /calls checkout/);
		});
	});

	it('keeps the total of structural neighbors within the small budget', async () => {
		await withStore(async store => {
			for (let index = 0; index < 12; index++) {
				store.upsertFile(`src/user.part${index}.ts`, `export function part${index}() { return ${index}; }\n`);
				store.upsertFile(`src/user.part${index}.test.ts`, `export function testPart${index}() { return ${index}; }\n`);
			}
			const seeds = Array.from({ length: 6 }, (_, index) => hit({ path: `src/user.part${index}.ts`, symbol: `part${index}`, startLine: 1, lane: 'symbol', score: 1 }));
			const out = (store as unknown as { expandRelated(h: CodeIndexHit[], n: number): CodeIndexHit[] }).expandRelated(seeds, 4);
			assert.ok(out.length - seeds.length <= 6, `at most 6 structural hits, got ${out.length - seeds.length}`);
			assert.ok(out.length > seeds.length);
		});
	});
});
