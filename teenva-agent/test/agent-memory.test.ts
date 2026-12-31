import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { planClearing } from '../src/agent-memory/clearing.ts';
import { buildWorkingCode, contextBudget } from '../src/agent-memory/context.ts';
import { focusRead, isExactRead, readRequest, readShare } from '../src/agent-memory/focus-read.ts';
import { indexSource } from '../src/agent-memory/index-source.ts';
import { ByteCache, evictInOrder, memoryLimits } from '../src/agent-memory/limits.ts';
import { ReadLog } from '../src/agent-memory/read-log.ts';
import { MemorySession } from '../src/agent-memory/session.ts';
import { MemoryStore, TurnOutputs } from '../src/agent-memory/store.ts';
import { TaskState } from '../src/agent-memory/task-state.ts';
import { changedRange, findLines, splitLines, splitWords } from '../src/agent-memory/text.ts';
import { buildFileTree, findSymbol, focusOf, selectParts, symbolAt } from '../src/agent-memory/tree.ts';
import { WorkspaceMemory } from '../src/agent-memory/workspace.ts';
import { CodeIndexStore, configureEmbedder } from '../src/code-index/index.ts';
import { holdsRequest, partitionForRebuild, summaryTranscript } from '../src/compaction.ts';
import { ToolResultCache } from '../src/tool-cache.ts';
import type { Message } from '../src/types.ts';

configureEmbedder({ enabled: false });

function fn(name: string, body: string, lines = 30): string {
	const filler = Array.from({ length: lines }, (_, index) => `  const value${index} = ${index};`);
	return [`export function ${name}(input: number) {`, `  ${body}`, ...filler, '  return input;', '}', ''].join('\n');
}

const FILES: Record<string, string> = {
	'src/shipping/shipments.ts': [
		`import { issueStock } from '../stock/stock';`,
		'',
		fn('listCarriers', 'const carriers = [];'),
		fn('shipOrder', 'issueStock(input); // shipment leaves the warehouse'),
		fn('printLabel', 'const label = "label";'),
		fn('trackParcel', 'const parcel = input;'),
		fn('cancelPickup', 'const pickup = input;'),
	].join('\n'),
	'src/stock/stock.ts': [fn('issueStock', 'const stock = input - 1;'), fn('countStock', 'const count = input;'), fn('restock', 'const more = input;')].join('\n'),
	'src/auth/login.ts': fn('loginUser', 'const session = input;'),
	'src/billing/invoice.ts': fn('createInvoice', 'const invoice = input;'),
	'README.md': ['# Intro', ...Array(40).fill('Some text.'), '## Shipping', ...Array(40).fill('Shipping rules.'), '## Other', ...Array(40).fill('More.')].join('\n'),
};

let root: string;
let store: CodeIndexStore;
const disk = new Map<string, string>();

function workspace(limit = 64 * 1024 * 1024): WorkspaceMemory {
	const memory = new WorkspaceMemory(root, { read: async file => disk.get(file) }, limit);
	memory.attach(indexSource(store));
	return memory;
}

before(() => {
	root = mkdtempSync(path.join(tmpdir(), 'agent-memory-'));
	store = CodeIndexStore.openWorkspace(root);
	for (const [file, text] of Object.entries(FILES)) {
		disk.set(file, text);
		store.upsertFile(file, text);
	}
	store.reresolveImports();
});

after(() => {
	store.close();
	rmSync(root, { recursive: true, force: true });
});

const SHIP = 'src/shipping/shipments.ts';

describe('agent memory', () => {
	it('splits identifiers and finds changed lines', () => {
		assert.deepEqual(splitWords('shipOrder_now'), ['ship', 'order', 'now']);
		assert.deepEqual(changedRange(['a', 'b', 'c'], ['a', 'x', 'c']), [2, 2]);
		assert.equal(changedRange(['a'], ['a']), undefined);
		assert.deepEqual(findLines(['a', 'b', 'c'], 'b\nc'), [2, 3]);
	});

	it('limits RAM and evicts in order', () => {
		const MB = 1024 * 1024;
		assert.equal(memoryLimits(undefined, 1024 * MB).total, 16 * MB);
		assert.equal(memoryLimits(undefined, 1024 * 1024 * MB).total, 64 * MB);
		assert.equal(memoryLimits(200).total, 200 * MB);
		const a = new ByteCache<number>(100);
		const b = new ByteCache<number>(100);
		a.set('x', 1, 50);
		a.set('y', 1, 50);
		b.set('z', 1, 50);
		evictInOrder(100, [{ bytes: () => a.bytes, trim: t => a.trim(t) }, { bytes: () => b.bytes, trim: t => b.trim(t) }]);
		assert.equal(a.bytes, 50);
		assert.equal(b.bytes, 50);
	});

	it('walks the file tree to the relevant function', async () => {
		const tree = (await workspace().tree(SHIP))!;
		const ship = findSymbol(tree, 'shipOrder')!;
		assert.ok(ship.end > ship.start + 20);
		assert.equal(symbolAt(tree, ship.start + 3)?.name, 'shipOrder');
		const parts = selectParts(tree, focusOf('why does `shipOrder` fail'), 60);
		assert.equal(parts[0].node.name, 'shipOrder');
		const readme = buildFileTree('README.md', splitLines(FILES['README.md']));
		assert.ok(readme.structured);
		assert.ok(findSymbol(readme, 'Shipping'));
	});

	it('reads the focused part and keeps exact reads exact', async () => {
		const tree = (await workspace().tree(SHIP))!;
		const wide = readRequest({ startLine: 1, endLine: 400 });
		assert.equal(isExactRead(wide, tree.lines.length), false);
		assert.equal(isExactRead(readRequest({ startLine: 20, endLine: 60 }), tree.lines.length), true);
		assert.equal(isExactRead(readRequest({ startLine: 1, endLine: 40 }), tree.lines.length), true);
		assert.equal(isExactRead(readRequest({ startLine: 1, endLine: 400, full: true }), tree.lines.length), true);
		const view = focusRead(tree, wide, 'Fix `shipOrder` so shipments leave')!;
		assert.match(view.text, /export function shipOrder/);
		assert.match(view.text, /outline: .*listCarriers/);
		assert.match(view.text, /imports: issueStock/);
		assert.ok(view.text.length < FILES[SHIP].length);
		const symbol = focusRead(tree, readRequest({ startLine: 1, endLine: 10, symbol: 'printLabel' }), '')!;
		assert.match(symbol.text, /export function printLabel/);
		assert.ok(readShare(8, 7) < readShare(8, 0));
	});

	it('handles repeated reads', () => {
		const log = new ReadLog();
		log.beginTurn(1);
		assert.equal(log.verdict('a.ts', 'h', [1, 100], 1).kind, 'new');
		log.add({ path: 'a.ts', ranges: [[1, 100]], hash: 'h', step: 1, callId: 'c1', focused: false });
		assert.equal(log.verdict('a.ts', 'h', [1, 100], 2).kind, 'in-context');
		assert.equal(log.verdict('a.ts', 'other', [1, 100], 2).kind, 'changed');
		log.clear('c1');
		assert.equal(log.verdict('a.ts', 'h', [1, 100], 2).kind, 'cleared');
		log.add({ path: 'a.ts', ranges: [[1, 100]], hash: 'h', step: 2, callId: 'c2', focused: false });
		assert.equal(log.verdict('a.ts', 'h', [1, 100], 3).kind, 'stop');
		log.beginTurn(4);
		assert.equal(log.verdict('a.ts', 'h', [1, 100], 4).kind, 'in-context');
	});

	it('keeps the task state across follow-ups and restarts', () => {
		const task = new TaskState();
		task.begin('Fix the shipping flow.\n- Ship orders only with stock\n- Print a label after shipping');
		assert.equal(task.requirements.length, 2);
		task.nextStep();
		task.setSteps({ todoList: [{ id: 1, title: 'Ship orders only with stock', status: 'completed' }, { id: 2, title: 'Print a label after shipping', status: 'in-progress' }] });
		assert.equal(task.currentStep?.id, '2');
		assert.equal(task.requirements[0].status, 'done');
		task.capture('Bug: `shipOrder` drops the stock check before shipping.', () => ({ path: SHIP, symbol: 'shipOrder', range: [1, 2], hash: 'x' }));
		assert.equal(task.findings.length, 1);
		task.refreshFindings(SHIP, ['changed', 'lines']);
		assert.equal(task.findings[0].stale, true);
		task.addEdit({ path: SHIP, range: [3, 4], diff: '+ x' });
		task.addCheck({ command: 'npm test', passed: false, errors: ['FAIL orders.test.ts'] });
		assert.match(task.render(), /Changed: src\/shipping\/shipments.ts L3-4/);
		assert.match(task.render(), /Last check: npm test failed/);
		const copy = new TaskState();
		copy.restore(JSON.parse(JSON.stringify(task.snapshot())));
		assert.equal(copy.request, task.request);
		copy.begin('also keep the old label');
		assert.deepEqual(copy.corrections, ['also keep the old label']);
		copy.trim();
		assert.equal(copy.edits.length, 1);
	});

	it('searches with typos, synonyms and filters and follows the graph', () => {
		const memory = workspace();
		const search = memory.search!;
		assert.equal(search.correct('shipOrdr'), 'shipOrder');
		assert.ok(search.expand('auth').related.includes('login'));
		assert.ok(search.search('shipOrdr fails').some(hit => hit.path === SHIP));
		assert.ok(search.search('order stock invoice', { filter: { folder: 'src/billing' } }).every(hit => hit.path.startsWith('src/billing/')));
		const links = memory.graph!.linksOf({ path: SHIP, symbol: 'shipOrder' });
		assert.ok(links.some(link => link.to.path === 'src/stock/stock.ts'));
		assert.ok(memory.graph!.spread([{ path: SHIP, symbol: 'shipOrder', score: 1 }]).length <= 6);
	});

	it('keeps the memory in the database and reuses it after a restart', async () => {
		const open = () => {
			const memory = new WorkspaceMemory(root, { read: async file => disk.get(file) }, 2 * 1024 * 1024, MemoryStore.open(root));
			memory.attach(indexSource(store));
			return memory;
		};
		const first = open();
		assert.ok(first.store);
		await first.warm();
		assert.equal(first.search!.correct('shipOrdr'), 'shipOrder');
		assert.equal(first.search!.bytes, 0);
		assert.ok(first.search!.search('shipOrdr fails').some(hit => hit.path === SHIP));
		const links = first.graph!.linksOf({ path: SHIP, symbol: 'shipOrder' });
		assert.ok(links.some(link => link.to.path === 'src/stock/stock.ts'));
		const tree = (await first.tree(SHIP))!;
		const session = new MemorySession(first, undefined, 'chat');
		session.task.begin('Fix `shipOrder`');
		session.beginStep([{ name: 'read_file' }]);
		await session.afterTool({ id: 'd1', name: 'read_file', input: { filePath: SHIP, startLine: 1, endLine: 400 }, output: FILES[SHIP], failed: false });
		assert.ok(session.task.bytes < 5_000);
		first.trees.clear();
		first.files.clear();
		session.observe([
			{ role: 'assistant', content: '', toolCalls: [{ id: 'd1', name: 'read_file', input: { filePath: SHIP } }] },
			{ role: 'assistant', content: 'The problem is that `shipOrder` issues stock without a check.' },
		]);
		assert.equal(session.task.findings[0]?.symbol, 'shipOrder');
		first.store.putTask('chat', session.task.snapshot());
		first.dispose();

		const second = open();
		assert.deepEqual(second.graph!.linksOf({ path: SHIP, symbol: 'shipOrder' }), links);
		assert.equal(findSymbol((await second.tree(SHIP))!, 'shipOrder')?.end, findSymbol(tree, 'shipOrder')?.end);
		const resumed = new MemorySession(second, undefined, 'chat');
		resumed.task.restore(second.store!.task('chat')!);
		assert.equal(resumed.task.reads.of(SHIP).length, 1);
		assert.deepEqual(resumed.task.reads.snapshot(SHIP)?.lines, splitLines(FILES[SHIP]));

		const outputs = new TurnOutputs(second.store!, 'turn', 'cache');
		const cache = new ToolResultCache();
		cache.use(outputs);
		cache.preview('call_9', 'y'.repeat(20_000));
		assert.ok(cache.read('call_9').startsWith('y'));
		outputs.drop();
		assert.equal(cache.has('call_9'), false);

		second.changed(SHIP);
		assert.equal(second.store!.links(SHIP, 'shipOrder'), undefined);
		second.store!.prune(0);
		assert.equal(second.store!.snapshot('chat', SHIP), undefined);
		second.dispose();
	});

	it('serves cached files only while they match', async () => {
		const memory = workspace();
		const first = (await memory.file('src/auth/login.ts'))!;
		disk.set('src/auth/login.ts', `${FILES['src/auth/login.ts']}\n// changed`);
		const second = (await memory.file('src/auth/login.ts'))!;
		disk.set('src/auth/login.ts', FILES['src/auth/login.ts']);
		assert.notEqual(first.hash, second.hash);
		assert.equal(await memory.file('.teenva/sessions/a.jsonl'), undefined);
		const hidden = new WorkspaceMemory(root, { read: async file => disk.get(file), hidden: async () => true }, 1e6);
		assert.equal(await hidden.file(SHIP), undefined);
	});

	it('runs a session of reads, edits and a rebuild', async () => {
		const session = new MemorySession(workspace());
		session.task.begin('Fix `shipOrder` so that stock is issued before the shipment leaves.');
		const input = { filePath: path.join(root, SHIP), startLine: 1, endLine: 400 };
		const read = async (id: string, extra = {}) => {
			session.beginStep([{ name: 'read_file' }]);
			return session.afterTool({ id, name: 'read_file', input: { ...input, ...extra }, output: FILES[SHIP], failed: false });
		};
		const first = await read('r1');
		assert.match(first, /outline:/);
		assert.equal(session.metrics.focusedReads, 1);
		assert.equal(await session.editCovered(SHIP, { oldString: 'issueStock(input);' }), true);
		assert.equal(await session.editCovered(SHIP, { oldString: 'const pickup = input;' }), false);
		session.observe([
			{ role: 'assistant', content: '', toolCalls: [{ id: 'r1', name: 'read_file', input }] },
			{ role: 'assistant', content: 'The problem is that `shipOrder` issues stock without a check.' },
		]);
		assert.equal(session.task.findings[0]?.symbol, 'shipOrder');
		const second = await read('r2');
		assert.notEqual(second, first);
		assert.match(await read('r3'), /Continue with/);
		assert.equal(await read('r4', { full: true }), FILES[SHIP]);
		const grep = await session.afterTool({ id: 'g', name: 'grep_search', input: { query: 'issueStock' }, output: `Found 1 match in 1 file for "issueStock"\n\n${path.join(root, SHIP)}\n38:  issueStock(input);`, failed: false });
		assert.match(grep, /\[shipOrder L/);
		const summary = (await session.summary(46_000, true))!;
		assert.match(summary, /Task: Fix `shipOrder`/);
		assert.match(summary, /Working code/);
		assert.match(await session.remember({ text: 'Use one transaction', kind: 'decision' }), /saved/);
	});

	it('clears old results and builds working code within budget', async () => {
		const task = new TaskState();
		task.begin('Fix `shipOrder`');
		const messages: Message[] = [];
		for (let index = 0; index < 6; index++) {
			messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `c${index}`, name: 'run_in_terminal', input: { command: 'npm test' } }] });
			messages.push({ role: 'tool', toolCallId: `c${index}`, content: `${'ok\n'.repeat(400)}Error: boom` });
		}
		const plan = planClearing(messages, task, root);
		assert.deepEqual([...plan.results.keys()], ['c0', 'c1', 'c2']);
		assert.match(plan.results.get('c0')!, /npm test[\s\S]*Error: boom/);
		const code = await buildWorkingCode(workspace(), task, 2_000);
		assert.ok(code.shown.some(item => item.path === SHIP));
		assert.ok(code.text.length <= 2_000 * 3.5 + 200);
		assert.equal(contextBudget(46_000).code, 12_000);
		assert.equal(contextBudget(46_000).system, 3_000);
		assert.equal(contextBudget(46_000).tools, 5_000);
	});

	it('rebuilds with the latest step and keeps the request', () => {
		const messages: Message[] = [
			{ role: 'user', content: 'Do it' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read_file', input: {} }] },
			{ role: 'tool', toolCallId: 'a', content: 'one' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 'b', name: 'read_file', input: {} }] },
			{ role: 'tool', toolCallId: 'b', content: 'two' },
		];
		const { head, tail } = partitionForRebuild(messages);
		assert.equal(head.length, 3);
		assert.equal(tail[1].toolCallId, 'b');
		assert.ok(holdsRequest([{ role: 'user', content: '<userRequest>Do   it</userRequest>' }], 'Do it'));
		assert.ok(!holdsRequest(tail, 'Do it'));
	});

	it('gives the summarizer relevant lines and finds cached output by either id', () => {
		const text = summaryTranscript([{ role: 'user', content: 'fix shipping' }, { role: 'tool', toolCallId: 'a', content: FILES[SHIP] }]);
		assert.match(text, /export function shipOrder/);
		const cache = new ToolResultCache();
		cache.preview('call_1__vscode-3', 'x'.repeat(20_000));
		assert.ok(cache.read('call_1').startsWith('x'));
		assert.ok(cache.read('/tmp/call_1__vscode-3/content.txt').startsWith('x'));
	});
});
