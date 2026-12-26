import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
	RenameLedger,
	StaleRenameGuard,
	acknowledgedKept,
	codeLines,
	detectRenames,
	editsFromPatch,
	editsFromToolCall,
	isScannablePath,
	isTrackableIdentifier,
	publishRenameLedger,
	publishedLedgerFor,
	readWorkspaceFiles,
	renamesFromDiff,
	scanBuiltNames,
	resetPublishedLedgers,
	scanStaleReferences,
	staleReferenceNudge,
	type EditRecord,
} from '../src/rename-check.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { scriptModel } from '../src/harness/script-model.ts';
import { VerificationTracker } from '../src/verification.ts';
import type { ModelResponse, RunOptions } from '../src/types.ts';

const edit = (before: string, after: string, file?: string): EditRecord => ({ path: file, before, after });
const pairs = (edits: EditRecord[]) => detectRenames(edits).map(rename => `${rename.from}>${rename.to}`);

describe('rename detector (6.3.F3)', () => {
	it('finds function, class, const, method, type and property renames', () => {
		assert.deepEqual(pairs([edit('export function openDatabase() {', 'export function openStore() {')]), ['openDatabase>openStore']);
		assert.deepEqual(pairs([edit('export class UserRepo {', 'export class AccountRepo {')]), ['UserRepo>AccountRepo']);
		assert.deepEqual(pairs([edit('export const MAX_RETRY_COUNT = 3;', 'export const MAX_ATTEMPT_COUNT = 3;')]), ['MAX_RETRY_COUNT>MAX_ATTEMPT_COUNT']);
		assert.deepEqual(pairs([edit('\tasync fetchUserProfile(id: string) {', '\tasync loadUserProfile(id: string) {')]), ['fetchUserProfile>loadUserProfile']);
		assert.deepEqual(pairs([edit('export interface ConnectionOpts {', 'export interface ConnectionOptions {')]), ['ConnectionOpts>ConnectionOptions']);
		assert.deepEqual(pairs([edit('export type ResultRow = {', 'export type QueryRow = {')]), ['ResultRow>QueryRow']);
		assert.deepEqual(pairs([edit('\tprivate cacheTimeout: number;', '\tprivate cacheExpiry: number;')]), ['cacheTimeout>cacheExpiry']);
	});

	it('handles camelCase to snake_case and python definitions', () => {
		assert.deepEqual(pairs([edit('def fetchUserProfile(id):', 'def fetch_user_profile(id):', 'a.py')]), ['fetchUserProfile>fetch_user_profile']);
		assert.deepEqual(pairs([edit('class order_item:', 'class OrderItem:')]), ['order_item>OrderItem']);
		assert.deepEqual(pairs([edit('func (s *Store) openDb() error {', 'func (s *Store) openStore() error {')]), ['openDb>openStore']);
		assert.deepEqual(pairs([edit('pub fn parse_header(x: &str) {', 'pub fn read_header(x: &str) {')]), ['parse_header>read_header']);
	});

	it('works on the partial fragments models send', () => {
		assert.deepEqual(pairs([edit('function openDatabase', 'function openStore')]), ['openDatabase>openStore']);
		assert.deepEqual(pairs([edit('const legacyTotals = compute(a)', 'const legacySummary = compute(a)')]), ['legacyTotals>legacySummary']);
	});

	it('follows a rename through several edits and collapses chains', () => {
		const edits = [
			edit('export function openDatabase() {', 'export function openStore() {', 'src/db.ts'),
			edit("import { openDatabase } from './db';", "import { openStore } from './db';", 'src/boot.ts'),
			edit('return openDatabase();', 'return openStore();', 'src/boot.ts'),
			edit('export function openStore() {', 'export function openStorage() {', 'src/db.ts'),
		];
		const found = detectRenames(edits);
		assert.deepEqual(found.map(rename => `${rename.from}>${rename.to}`), ['openDatabase>openStorage', 'openStore>openStorage']);
		assert.equal(found[0]!.paths[0], 'src/db.ts');
	});

	it('drops a rename that is undone and a name that an edit declares again as an alias', () => {
		assert.deepEqual(pairs([
			edit('function openDatabase() {', 'function openStore() {'),
			edit('function openStore() {', 'function openDatabase() {'),
		]), []);
		assert.deepEqual(pairs([
			edit('export function openDatabase() {', 'export function openStore() {'),
			edit('export function openStore() {}', 'export function openStore() {}\nexport const openDatabase = openStore;'),
		]), []);
	});

	it('does not call an edit a rename when the old name stays in the replacement', () => {
		assert.deepEqual(pairs([edit('export function openDatabase() {', '/** @deprecated */\nexport function openDatabase() {\n}\nexport function openStore() {')]), []);
	});

	it('is conservative: not a declaration, not similar, not a real identifier', () => {
		// Call sites only. A rename needs a declaration edit.
		assert.deepEqual(pairs([edit('return openDatabase();', 'return openStore();')]), []);
		// A different function written in its place with a different shape.
		assert.deepEqual(pairs([edit('function computeTotal(items) {', 'function renderInvoiceHeader(order, locale, currency) {')]), []);
		// Too short, a keyword, a common word.
		assert.deepEqual(pairs([edit('function go() {', 'function run() {')]), []);
		assert.deepEqual(pairs([edit('const data = 1;', 'const payload = 1;')]), []);
		assert.deepEqual(pairs([edit('function process() {', 'function handleRequest() {')]), []);
		// A body edit that changes no declaration.
		assert.deepEqual(pairs([edit('function openDatabase() {\n  return 1;\n}', 'function openDatabase() {\n  return 2;\n}')]), []);
		// A signature change keeps the name.
		assert.deepEqual(pairs([edit('export function openDatabase(a) {', 'export function openDatabase(a, b) {')]), []);
		assert.equal(isTrackableIdentifier('ab'), false);
		assert.equal(isTrackableIdentifier('return'), false);
		assert.equal(isTrackableIdentifier('result'), false);
		assert.equal(isTrackableIdentifier('openDatabase'), true);
		assert.equal(isTrackableIdentifier('get', 'method'), false);
	});

	it('reads edits from tool calls, patches and unified diffs', () => {
		assert.deepEqual(editsFromToolCall('replace_string_in_file', { filePath: '/w/a.ts', oldString: 'a', newString: 'b' }), [{ path: '/w/a.ts', before: 'a', after: 'b' }]);
		const multi = editsFromToolCall('multi_replace_string_in_file', { replacements: [{ filePath: '/w/a.ts', oldString: 'a', newString: 'b' }, { filePath: '/w/b.ts', oldString: 'c', newString: 'd' }] });
		assert.deepEqual(multi.map(item => item.path), ['/w/a.ts', '/w/b.ts']);
		assert.deepEqual(editsFromToolCall('edit', { path: 'src/db.ts', old: 'x', new: 'y' }).length, 1);
		assert.deepEqual(editsFromToolCall('create_file', { filePath: '/w/a.ts', content: 'x' }), []);
		const patch = '*** Begin Patch\n*** Update File: src/db.ts\n@@\n-export function openDatabase() {\n+export function openStore() {\n   return 1;\n*** End Patch';
		const fromPatch = editsFromToolCall('apply_patch', { input: patch });
		assert.equal(fromPatch.length, 1);
		assert.equal(fromPatch[0]!.path, 'src/db.ts');
		assert.deepEqual(detectRenames(fromPatch).map(item => item.to), ['openStore']);
		const unified = 'diff --git a/src/db.ts b/src/db.ts\n--- a/src/db.ts\n+++ b/src/db.ts\n@@ -1,2 +1,2 @@\n-export function openDatabase() {\n+export function openStore() {\n   return 1;\n';
		assert.equal(editsFromPatch(unified)[0]!.path, 'src/db.ts');
		assert.deepEqual(renamesFromDiff(unified).map(item => item.from), ['openDatabase']);
	});

	it('marks an unexported const as local', () => {
		assert.equal(detectRenames([edit('\tconst legacyTotals = 1;', '\tconst legacySummary = 1;')])[0]!.local, true);
		assert.equal(detectRenames([edit('export const legacyTotals = 1;', 'export const legacySummary = 1;')])[0]!.local, false);
		assert.equal(detectRenames([edit('function legacyTotals() {', 'function legacySummary() {')])[0]!.local, false);
	});
});

describe('stale reference scan (6.3.F3)', () => {
	const rename = (from: string, to: string, paths: string[] = ['src/db.ts'], local = false) => ({ from, to, kind: 'function' as const, paths, local });

	it('reports file:line of whole-word uses that remain', () => {
		const hits = scanStaleReferences([rename('openDatabase', 'openStore')], [
			{ path: 'src/db.ts', content: 'export function openStore() { return 1; }\n' },
			{ path: 'src/boot.ts', content: "import { openStore } from './db';\nexport const a = openDatabase();\n" },
			{ path: 'src/more.ts', content: 'x\ny\nopenDatabase(1);\n' },
		]);
		assert.deepEqual(hits.map(hit => `${hit.file}:${hit.line}`), ['src/boot.ts:2', 'src/more.ts:3']);
	});

	it('does not match the old name inside a longer identifier', () => {
		const hits = scanStaleReferences([rename('openDatabase', 'openStore')], [
			{ path: 'src/a.ts', content: 'openDatabaseAsync();\nreopenDatabase();\nopenDatabase_v2();\n$openDatabase;\n' },
		]);
		assert.deepEqual(hits, []);
	});

	it('ignores comments, strings, prose and changelog files', () => {
		const files = [
			{ path: 'src/a.ts', content: "// openDatabase was renamed\n/* openDatabase\n   still mentioned */\nconst s = 'openDatabase';\nconst t = `call openDatabase now`;\n" },
			{ path: 'README.md', content: 'Use openDatabase()\n' },
			{ path: 'CHANGELOG', content: 'renamed openDatabase\n' },
			{ path: 'docs/MIGRATION.txt', content: 'openDatabase -> openStore\n' },
			{ path: 'a.py', content: '# openDatabase\n"""\nopenDatabase doc\n"""\nx = 1\n' },
		];
		assert.deepEqual(scanStaleReferences([rename('openDatabase', 'openStore')], files), []);
	});

	it('still sees code inside a template literal expression and after a comment', () => {
		const hits = scanStaleReferences([rename('openDatabase', 'openStore')], [
			{ path: 'src/a.ts', content: 'const s = `value ${openDatabase()} text`;\nopenDatabase(); // trailing note\n' },
		]);
		assert.deepEqual(hits.map(hit => hit.line), [1, 2]);
	});

	it('skips build output, node_modules and oversize or binary files', () => {
		const big = `openDatabase();\n${'x'.repeat(600 * 1024)}`;
		const files = [
			{ path: 'node_modules/pkg/index.js', content: 'openDatabase();' },
			{ path: 'dist/app.js', content: 'openDatabase();' },
			{ path: 'build/app.js', content: 'openDatabase();' },
			{ path: 'src/big.ts', content: big },
			{ path: 'src/bin.ts', content: 'openDatabase();\u0000\u0001' },
			{ path: 'src/app.min.js', content: 'openDatabase();' },
		];
		assert.deepEqual(scanStaleReferences([rename('openDatabase', 'openStore')], files), []);
		assert.equal(isScannablePath('/w/node_modules/x/y.ts'), false);
		assert.equal(isScannablePath('/w/src/y.ts'), true);
	});

	it('does not report a file that declares the same name itself (shadowed in another file)', () => {
		const hits = scanStaleReferences([{ ...rename('processRequest', 'handleRequest'), kind: 'method' as const }], [
			{ path: 'src/a.ts', content: 'class A {\n\thandleRequest() {\n\t}\n}\n' },
			{ path: 'src/other.ts', content: 'class B {\n\tprocessRequest(x) {\n\t\treturn 1;\n\t}\n\trun() { this.processRequest(1); }\n}\n' },
			{ path: 'src/user.ts', content: 'b.processRequest(2);\n' },
		].map(file => file), { root: undefined });
		// other.ts has its own declaration. user.ts has a plain call and is reported.
		assert.deepEqual(hits.map(hit => hit.file), ['src/user.ts']);
	});

	it('does not report anything when an edited file keeps an alias on purpose', () => {
		const files = [
			{ path: 'src/db.ts', content: 'export function openStore() {}\n/** @deprecated use openStore */\nexport const openDatabase = openStore;\n' },
			{ path: 'src/boot.ts', content: 'openDatabase();\n' },
		];
		assert.deepEqual(scanStaleReferences([rename('openDatabase', 'openStore')], files), []);
		const reexport = [
			{ path: 'src/db.ts', content: 'export { openStore as openDatabase, openStore };\n' },
			{ path: 'src/boot.ts', content: 'openDatabase();\n' },
		];
		assert.deepEqual(scanStaleReferences([rename('openDatabase', 'openStore')], reexport), []);
	});

	it('skips a use whose line or the line before says deprecated or compat', () => {
		const files = [{ path: 'src/a.ts', content: '// kept for backward compat\nopenDatabase();\nopenDatabase();\n' }];
		assert.deepEqual(scanStaleReferences([rename('openDatabase', 'openStore')], files).map(hit => hit.line), [3]);
	});

	it('limits a local variable to its own file, unless the file exports it', () => {
		const local = { ...rename('legacyTotals', 'legacySummary', ['src/a.ts'], true), kind: 'value' as const };
		const files = [
			{ path: 'src/a.ts', content: 'function f() {\n\tconst legacySummary = 1;\n\treturn legacyTotals;\n}\n' },
			{ path: 'src/b.ts', content: 'function g() {\n\tconst legacyTotals = 2;\n\treturn legacyTotals;\n}\n' },
		];
		assert.deepEqual(scanStaleReferences([local], files).map(hit => `${hit.file}:${hit.line}`), ['src/a.ts:3']);
		const exported = [
			{ path: 'src/a.ts', content: 'export const legacySummary = 1;\n' },
			{ path: 'src/b.ts', content: 'use(legacyTotals);\n' },
		];
		assert.deepEqual(scanStaleReferences([local], exported).map(hit => hit.file), ['src/b.ts']);
	});

	it('is not fooled by a local that is a substring of another identifier', () => {
		const local = { ...rename('legacyTotals', 'legacySummary', ['src/a.ts'], true), kind: 'value' as const };
		const files = [{ path: 'src/a.ts', content: 'const legacySummary = 1;\nconst legacyTotalsMap = {};\nlegacyTotalsMap.x = 1;\n' }];
		assert.deepEqual(scanStaleReferences([local], files), []);
	});

	it('shows paths relative to the root', () => {
		const hits = scanStaleReferences([rename('openDatabase', 'openStore', ['/w/src/db.ts'])], [{ path: '/w/src/boot.ts', content: 'openDatabase();\n' }], { root: '/w' });
		assert.equal(hits[0]!.file, 'src/boot.ts');
	});

	it('blanks comments and strings without moving lines', () => {
		const lines = codeLines("const a = 'x'; // c\n/* a\nb */ const q = 1;\nconst r = `a${b}c`;\n", 'f.ts');
		assert.equal(lines.length, 5);
		assert.equal(lines[0]!.includes('const a ='), true);
		assert.equal(lines[0]!.includes('x'), false);
		assert.equal(lines[2]!.includes('const q'), true);
		assert.equal(lines[3]!.includes('b'), true);
		assert.equal(lines[3]!.includes('a${'), false);
	});
});

describe('stale rename guard (6.3.F3)', () => {
	const hitsFiles = [{ path: 'src/boot.ts', content: 'openDatabase();\n' }];
	const base = { renames: [{ from: 'openDatabase', to: 'openStore', kind: 'function' as const, paths: ['src/db.ts'], local: false }], files: async () => hitsFiles };

	it('refuses once with a concrete list, then lets the finish through with a warning', async () => {
		const guard = new StaleRenameGuard();
		const first = await guard.check(base);
		assert.match(first.nudge ?? '', /openDatabase.*openStore/);
		assert.match(first.nudge ?? '', /src\/boot\.ts:1/);
		assert.match(first.nudge ?? '', /kept on purpose/);
		const second = await guard.check(base);
		assert.equal(second.nudge, undefined);
		assert.match(second.warning ?? '', /src\/boot\.ts:1/);
	});

	it('accepts an explicit kept-on-purpose acknowledgement', async () => {
		const guard = new StaleRenameGuard();
		let scanned = false;
		const result = await guard.check({ ...base, files: async () => { scanned = true; return hitsFiles; }, texts: ['Renamed it. Kept on purpose: openDatabase stays in boot.ts as a deprecated alias.'] });
		assert.equal(result.nudge, undefined);
		assert.equal(result.warning, undefined);
		assert.equal(acknowledgedKept('openDatabase', ['openDatabase is intentionally kept']), true);
		assert.equal(acknowledgedKept('openDatabase', ['I renamed openDatabase to openStore everywhere.']), false);
		assert.equal(acknowledgedKept('openDatabase', ['kept the tests green']), false);
	});

	it('says nothing when no reference remains, and a failing scan never blocks', async () => {
		const guard = new StaleRenameGuard();
		assert.deepEqual((await guard.check({ ...base, files: async () => [{ path: 'src/boot.ts', content: 'openStore();\n' }] })).nudge, undefined);
		assert.equal((await new StaleRenameGuard().check({ ...base, files: async () => { throw new Error('disk'); } })).nudge, undefined);
		assert.equal((await new StaleRenameGuard().check({ ...base, renames: [] })).nudge, undefined);
	});

	it('lists at most 10 locations', () => {
		const hits = Array.from({ length: 25 }, (_, index) => ({ name: 'openDatabase', to: 'openStore', file: `src/f${index}.ts`, line: index + 1, text: 'openDatabase();' }));
		const text = staleReferenceNudge(hits);
		assert.equal(text.split('\n').filter(line => line.startsWith('- ')).length, 10);
		assert.match(text, /and 15 more/);
	});
});

describe('ledger and tracker (6.3.F3)', () => {
	it('records renames from edit tool calls and announces each once', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: false, referencesBeforeChange: false });
		tracker.afterTool('replace_string_in_file', { filePath: '/w/src/db.ts', oldString: 'export function openDatabase() {', newString: 'export function openStore() {' }, 'ok', false);
		assert.deepEqual(tracker.renames.renames.map(item => item.from), ['openDatabase']);
		assert.match(tracker.takeRenameHint() ?? '', /openDatabase.*openStore/);
		assert.equal(tracker.takeRenameHint(), undefined);
		tracker.afterTool('copilot_replaceString', { filePath: '/w/src/boot.ts', oldString: 'openDatabase()', newString: 'openStore()' }, 'ok', false);
		assert.equal(tracker.takeRenameHint(), undefined);
	});

	it('ignores a failed edit and honours the off switch', () => {
		const tracker = new VerificationTracker({ staleRenames: false });
		tracker.afterTool('replace_string_in_file', { filePath: '/w/a.ts', oldString: 'function openDatabase', newString: 'function openStore' }, 'ok', false);
		assert.equal(tracker.renames.editCount, 0);
		assert.equal(tracker.takeRenameHint(), undefined);
		const on = new VerificationTracker();
		on.afterTool('replace_string_in_file', { filePath: '/w/a.ts', oldString: 'function openDatabase', newString: 'function openStore' }, 'oops', true);
		assert.equal(on.renames.editCount, 0);
	});

	it('publishes a ledger so the editor gate can find it by touched file', () => {
		resetPublishedLedgers();
		const mine = new VerificationTracker({ publishRenames: true });
		const other = new VerificationTracker({ publishRenames: true });
		mine.afterTool('replace_string_in_file', { filePath: '/w/src/db.ts', oldString: 'function openDatabase', newString: 'function openStore' }, 'ok', false);
		other.afterTool('replace_string_in_file', { filePath: '/w/src/x.ts', oldString: 'a', newString: 'b' }, 'ok', false);
		assert.equal(publishedLedgerFor(['/w/src/db.ts']), mine.renames);
		assert.equal(publishedLedgerFor(['/w/src/unrelated.ts']), undefined);
		const standalone = new RenameLedger();
		publishRenameLedger(standalone);
		assert.equal(publishedLedgerFor(['/w/src/db.ts']), mine.renames, 'an empty ledger is never picked');
		resetPublishedLedgers();
	});
});

describe('readWorkspaceFiles (6.3.F3)', () => {
	it('walks a directory with the agent ignore rules', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'rename-check-'));
		try {
			await mkdir(path.join(root, 'src'), { recursive: true });
			await mkdir(path.join(root, 'node_modules/p'), { recursive: true });
			await mkdir(path.join(root, 'dist'), { recursive: true });
			await mkdir(path.join(root, 'gen'), { recursive: true });
			await writeFile(path.join(root, 'src/a.ts'), 'openDatabase();\n');
			await writeFile(path.join(root, 'src/img.png'), 'openDatabase();\n');
			await writeFile(path.join(root, 'node_modules/p/i.js'), 'openDatabase();\n');
			await writeFile(path.join(root, 'dist/o.js'), 'openDatabase();\n');
			await writeFile(path.join(root, 'gen/g.ts'), 'openDatabase();\n');
			await writeFile(path.join(root, '.gitignore'), 'gen/\n');
			const files = await readWorkspaceFiles(root);
			assert.deepEqual(files.map(file => path.relative(root, file.path)), ['src/a.ts']);
			const overridden = await readWorkspaceFiles(root, { overrides: new Map([[path.join(root, 'src/a.ts'), 'openStore();\n']]) });
			assert.equal(overridden[0]!.content, 'openStore();\n');
			assert.equal((await readWorkspaceFiles(root, { maxFiles: 0 })).length, 0);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe('names built from pieces', () => {
	const renamed = (from: string, file = 'src/a.js') => [{ from, to: 'other', kind: 'function' as const, paths: [file], local: false }];
	const found = (from: string, line: string, file = 'src/use.js', declared = 'src/a.js') => scanBuiltNames(renamed(from, declared), [{ path: file, content: `${line}\n` }]).length === 1;

	it('finds every common way to build the old name', () => {
		assert.ok(found('onPaid', 'const run = handlers[`on${event}`];'));
		assert.ok(found('easeSoft', 'const ease = curves[`ease${name[0].toUpperCase()}${name.slice(1)}`];'));
		assert.ok(found('paidHandler', 'const run = all[`${event}Handler`];'));
		assert.ok(found('getUserName', "const read = api['get' + field];"));
		assert.ok(found('getUserAsync', 'const read = api[`get${what}Async`];'));
		assert.ok(found('to_miles', "f = getattr(convert, f'to_{unit}', None)", 'u/command.py', 'u/convert.py'));
		assert.ok(found('to_miles', 'f = getattr(convert, "to_%s" % unit)', 'u/command.py', 'u/convert.py'));
		assert.ok(found('to_miles', "f = getattr(convert, 'to_{}'.format(unit))", 'u/command.py', 'u/convert.py'));
		assert.ok(found('to_miles', "f = getattr(convert, 'to_' + unit)", 'u/command.py', 'u/convert.py'));
		assert.ok(found('to_miles', 'public_send("to_#{unit}")', 'u/command.rb', 'u/convert.rb'));
	});

	it('leaves out text that cannot give the old name', () => {
		assert.ok(!found('calculate', 'const x = all[`cal${part}`];'), 'a hole starts at a word of the name');
		assert.ok(!found('onPaid', 'const x = `on ${day}`;'), 'a sentence is not a name');
		assert.ok(!found('onPaid', 'const x = `${a}${b}`;'), 'nothing fixed');
		assert.ok(!found('onPaid', '// handlers[`on${event}`]'), 'a comment');
		assert.ok(!found('onPaid', 'const x = handlers[`off${event}`];'));
		assert.ok(!found('run_report', "id = f'run_{run.id}'", 'a.py', 'b.py'), 'Python without a lookup');
		assert.ok(!found('to_miles', "f = getattr(convert, f'to_{unit}')", 'u/command.py', 'src/a.js'), 'another language');
		assert.ok(!found('onPaid', 'const x = handlers[`on${event}`];', 'src/use.test.js'), 'a test');
		assert.equal(scanBuiltNames([{ ...renamed('onPaid')[0]!, local: true }], [{ path: 'src/use.js', content: 'handlers[`on${event}`]' }]).length, 0, 'a local variable');
	});

	it('says nothing when the old name is still declared as an alias', () => {
		const files = [{ path: 'src/a.js', content: 'export const onPaid = other;' }, { path: 'src/use.js', content: 'handlers[`on${event}`]' }];
		assert.equal(scanBuiltNames(renamed('onPaid'), files).length, 0);
		assert.equal(scanBuiltNames(renamed('onPaid'), files.slice(1)).length, 1);
	});

	it('is not switched off by an answer that only says the rename is done', () => {
		for (const text of [
			'Renamed check_email to check_address in forms/checks.py and updated all references: forms/newsletter.py (import alias).',
			'Renamed `check_email` to `check_address` (validation logic unchanged) and updated all references. No check_email remains.',
			'No references to check_email remain, the behaviour is unchanged.',
		]) {
			assert.equal(acknowledgedKept('check_email', [text]), false, text);
		}
		assert.ok(acknowledgedKept('check_email', ['Renamed check_email to check_address and kept check_email as a deprecated alias.']));
		assert.ok(acknowledgedKept('check_email', ['check_email is kept on purpose for old plugins.']));
	});

	it('asks even when a text says that another name is kept', async () => {
		const files = async () => [{ path: 'src/use.js', content: 'handlers[`on${event}`]();\n' }];
		const texts = ['I rename onPaid everywhere and keep onPaidLate unchanged.'];
		assert.match((await new StaleRenameGuard().check({ renames: renamed('onPaid'), files, texts })).nudge ?? '', /src\/use\.js:1/);
	});

	it('asks once, and not about a line the turn already edited', async () => {
		const files = async () => [{ path: 'src/use.js', content: 'const run = handlers[`on${alias[event] ?? event}`];\n' }];
		const input = { renames: renamed('onPaid'), files };
		const guard = new StaleRenameGuard();
		const first = await guard.check(input);
		assert.match(first.nudge ?? '', /`onPaid` \(renamed to `other`\)[^]*- src\/use\.js:1: /);
		assert.deepEqual(await guard.check(input), { hits: [] });
		const edits = [edit('const run = handlers[`on${event}`];', 'const run = handlers[`on${alias[event] ?? event}`];', 'src/use.js')];
		assert.equal((await new StaleRenameGuard().check({ ...input, edits })).nudge, undefined);
	});
});

describe('runtime finish gate on a rename (6.3.F3)', () => {
	const baseFiles = {
		'/work/src/db.ts': 'export function openDatabase() { return 1; }\n',
		'/work/src/boot.ts': "import { openDatabase } from './db';\nexport function boot() { return openDatabase(); }\n",
		'/work/src/legacy.ts': "import { openDatabase } from './db';\nexport const legacy = openDatabase();\n",
	};

	const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };
	const OFF = { review: false, requirements: false, verify: false, readBeforeEdit: false, referencesBeforeChange: false };

	async function run(script: ModelResponse[], guards: RunOptions['guards'] = OFF, files: Record<string, string> = {}) {
		const host = new MemoryHost('/work');
		for (const [file, content] of Object.entries({ ...baseFiles, ...files })) {
			host.files.set(file, content);
		}
		const result = await runAgent({ profile, host, mode: 'agent', userMessage: 'Rename openDatabase to openStore in src/', model: scriptModel(script), backoff: async () => {}, harnessTools: true, approve: async () => true, maxTurns: 30, guards });
		const outputs = result.messages.filter(message => message.role === 'tool').map(message => message.content);
		return { result, host, outputs };
	}

	const edit1 = { toolCalls: [{ id: 'e1', name: 'edit', input: { path: 'src/db.ts', old: 'function openDatabase', new: 'function openStore' } }] };
	const edit2 = { toolCalls: [{ id: 'e2', name: 'edit', input: { path: 'src/boot.ts', old: 'import { openDatabase }', new: 'import { openStore }' } }] };
	const edit3 = { toolCalls: [{ id: 'e3', name: 'edit', input: { path: 'src/boot.ts', old: 'return openDatabase()', new: 'return openStore()' } }] };
	const finish = (summary: string) => ({ toolCalls: [{ id: 'f', name: 'finish', input: { summary, files: ['src/db.ts', 'src/boot.ts'] } }] });

	it('refuses the first finish, lists legacy.ts, and finishes after the model fixes it', async () => {
		const fix = { toolCalls: [
			{ id: 'e4', name: 'edit', input: { path: 'src/legacy.ts', old: 'import { openDatabase }', new: 'import { openStore }' } },
			{ id: 'e5', name: 'edit', input: { path: 'src/legacy.ts', old: 'openDatabase();', new: 'openStore();' } },
		] };
		const { result, outputs } = await run([edit1, edit2, edit3, finish('renamed'), fix, finish('renamed everywhere')]);
		const refusal = outputs.find(output => output.startsWith('finish refused'));
		assert.ok(refusal, 'the first finish is refused');
		assert.match(refusal!, /src\/legacy\.ts:1/);
		assert.match(refusal!, /src\/legacy\.ts:2/);
		assert.doesNotMatch(refusal!, /src\/boot\.ts/);
		assert.equal(result.stopReason, 'finish');
	});

	it('refuses the first finish when a line can still build the old name', async () => {
		const { result, outputs } = await run([edit1, edit2, edit3, finish('done'), finish('done')], OFF, {
			'/work/src/legacy.ts': "import * as db from './db';\nexport const open = (what: string) => db[`open${what}`]();\n",
		});
		const refusals = outputs.filter(output => output.startsWith('finish refused'));
		assert.equal(refusals.length, 1);
		assert.match(refusals[0]!, /src\/legacy\.ts:2/);
		assert.equal(result.stopReason, 'finish');
	});

	it('lets the model finish on the second try with a warning when it ignores the list', async () => {
		const { result, outputs } = await run([edit1, edit2, edit3, finish('renamed'), finish('renamed')]);
		assert.equal(outputs.filter(output => output.startsWith('finish refused')).length, 1);
		assert.equal(result.stopReason, 'finish');
		assert.match(outputs[outputs.length - 1]!, /Warning: rename check:.*legacy\.ts:1/);
	});

	it('accepts "kept on purpose" in the finish summary', async () => {
		const { result, outputs } = await run([edit1, edit2, edit3, finish('Renamed. Kept on purpose: openDatabase in legacy.ts is a deprecated alias consumer.')]);
		assert.equal(outputs.filter(output => output.startsWith('finish refused')).length, 0);
		assert.equal(result.stopReason, 'finish');
	});

	it('adds a hint to the edit result that renames a declaration', async () => {
		const { outputs } = await run([edit1, edit2, edit3, finish('kept on purpose: openDatabase')]);
		assert.match(outputs[0]!, /renames `openDatabase` to `openStore`/);
		assert.doesNotMatch(outputs[1]!, /renames/);
	});

	it('does nothing with the switch off', async () => {
		const { result, outputs } = await run([edit1, edit2, edit3, finish('renamed')], { ...OFF, staleRenames: false });
		assert.equal(outputs.filter(output => output.startsWith('finish refused')).length, 0);
		assert.doesNotMatch(outputs[0]!, /renames/);
		assert.equal(result.stopReason, 'finish');
	});
});
