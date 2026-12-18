import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { compileJudgePattern, globToRegExp, parseHarnessTask, runJudges, type HarnessTask, type JudgeSpec } from '../src/harness/index.ts';

const ROOT = '/repo';

function judge(spec: JudgeSpec, files: Record<string, string>) {
	const host = new MemoryHost(ROOT);
	for (const [rel, content] of Object.entries(files)) {
		host.files.set(`${ROOT}/${rel}`, content);
	}
	const task: HarnessTask = { id: 't', title: 't', prompt: 'p', judges: [spec] };
	const [result] = runJudges({
		task, host, result: { stopReason: 'finish', messages: [] } as never, filesTouched: [], toolsUsed: [], commands: [], turns: 1, latencyMs: 1,
	});
	return result;
}

describe('regex judges', () => {
	it('fileMatches passes when the file text matches, fails when it does not, and names the line', () => {
		const files = { 'a.py': 'import os\n\ndef run():\n    return eval(x)\n' };
		const hit = judge({ type: 'fileMatches', path: 'a.py', pattern: 'eval\\(' }, files);
		assert.equal(hit.passed, true);
		assert.match(hit.detail, /line 4/);
		const miss = judge({ type: 'fileMatches', path: 'a.py', pattern: 'exec\\(' }, files);
		assert.equal(miss.passed, false);
		assert.equal(miss.type, 'fileMatches');
	});

	it('fileNotMatches passes when the pattern is absent and fails, with the line, when it is present', () => {
		const files = { 'a.py': 'x = 1\nrequests.get(url, verify=False)\n' };
		const bad = judge({ type: 'fileNotMatches', path: 'a.py', pattern: 'verify\\s*=\\s*False' }, files);
		assert.equal(bad.passed, false);
		assert.match(bad.detail, /line 2/);
		assert.equal(bad.type, 'fileNotMatches');
		assert.equal(judge({ type: 'fileNotMatches', path: 'a.py', pattern: 'eval\\(' }, files).passed, true);
	});

	it('honours flags: i, m and s change what matches; g and y are ignored', () => {
		const files = { 'a.txt': 'Idempotency-Key header\nsecond line' };
		assert.equal(judge({ type: 'fileMatches', path: 'a.txt', pattern: 'idempotency-key' }, files).passed, false);
		assert.equal(judge({ type: 'fileMatches', path: 'a.txt', pattern: 'idempotency-key', flags: 'i' }, files).passed, true);
		assert.equal(judge({ type: 'fileMatches', path: 'a.txt', pattern: 'header.second' }, files).passed, false);
		assert.equal(judge({ type: 'fileMatches', path: 'a.txt', pattern: 'header.second', flags: 's' }, files).passed, true);
		assert.equal(judge({ type: 'fileMatches', path: 'a.txt', pattern: '^second', flags: 'm' }, files).passed, true);
		// `g` would make a reused RegExp stateful; the judge drops it so the answer does not depend on call order.
		assert.equal(judge({ type: 'fileMatches', path: 'a.txt', pattern: 'second', flags: 'g' }, files).passed, true);
	});

	it('reports a bad pattern, bad flags or a missing pattern as a failed judge, not an exception', () => {
		const files = { 'a.txt': 'x' };
		assert.match(judge({ type: 'fileMatches', path: 'a.txt', pattern: '(' }, files).detail, /bad pattern/);
		assert.match(judge({ type: 'fileMatches', path: 'a.txt', pattern: 'x', flags: 'z' }, files).detail, /bad flags/);
		assert.match(judge({ type: 'fileNotMatches', path: 'a.txt' }, files).detail, /needs a pattern/);
		assert.equal(judge({ type: 'fileNotMatches', path: 'a.txt', pattern: '(' }, files).passed, false);
		assert.equal(judge({ type: 'anyFileNotMatches', paths: ['*'], pattern: '(' }, files).passed, false);
	});

	it('a missing file fails fileMatches and satisfies fileNotMatches (it has nothing to match)', () => {
		assert.equal(judge({ type: 'fileMatches', path: 'gone.py', pattern: 'x' }, {}).passed, false);
		assert.equal(judge({ type: 'fileNotMatches', path: 'gone.py', pattern: 'x' }, {}).passed, true);
	});

	it('anyFileNotMatches fails when ANY listed file matches, and names the file and line', () => {
		const files = {
			'src/a.ts': 'export const a = 1;\n',
			'src/deep/b.ts': 'const k = "abc";\nconst x: any = 1;\n',
			'README.md': 'any text',
		};
		const result = judge({ type: 'anyFileNotMatches', paths: ['src/**/*.ts'], pattern: ':\\s*any\\b' }, files);
		assert.equal(result.passed, false);
		assert.match(result.detail, /src\/deep\/b\.ts:2/);
		const clean = judge({ type: 'anyFileNotMatches', paths: ['src/*.ts'], pattern: ':\\s*any\\b' }, files);
		assert.equal(clean.passed, true, 'src/*.ts does not reach src/deep');
		assert.match(clean.detail, /1 file/);
	});

	it('anyFileNotMatches passes over a path list that matches no file, and needs paths', () => {
		assert.equal(judge({ type: 'anyFileNotMatches', paths: ['nothing/**'], pattern: 'x' }, { 'a.ts': 'x' }).passed, true);
		const none = judge({ type: 'anyFileNotMatches', pattern: 'x' }, { 'a.ts': 'x' });
		assert.equal(none.passed, false);
		assert.match(none.detail, /needs paths/);
	});

	it('anyFileMatches passes when any listed file matches', () => {
		const files = { 'test/a.test.js': 'test("x")', 'test/b.test.js': 'slugify("  a")' };
		assert.equal(judge({ type: 'anyFileMatches', paths: ['test/**'], pattern: 'slugify\\(' }, files).passed, true);
		const miss = judge({ type: 'anyFileMatches', paths: ['src/**'], pattern: 'slugify\\(' }, files);
		assert.equal(miss.passed, false);
		assert.match(miss.detail, /no file/);
	});

	it('never scans .teenva session files unless a path names them', () => {
		const files = { 'src/a.ts': 'ok', '.teenva/sessions/s.jsonl': 'const x: any = 1', '.teenva/sessions/s.knowledge.json': 'secret-token-123' };
		assert.equal(judge({ type: 'anyFileNotMatches', paths: ['**'], pattern: ':\\s*any\\b|secret-token' }, files).passed, true);
		assert.equal(judge({ type: 'anyFileNotMatches', paths: ['.teenva/**'], pattern: 'secret-token' }, files).passed, false);
	});

	it('copies the role onto the result and leaves existing judges alone', () => {
		const withRole = judge({ type: 'fileContains', path: 'a.txt', contains: 'x', role: 'functional' }, { 'a.txt': 'x' });
		assert.equal(withRole.role, 'functional');
		assert.equal(withRole.passed, true);
		const plain = judge({ type: 'fileContains', path: 'a.txt', contains: 'x' }, { 'a.txt': 'x' });
		assert.equal('role' in plain, false);
		assert.equal(judge({ type: 'fileNotContains', path: 'a.txt', contains: 'x' }, { 'a.txt': 'x' }).passed, false);
		assert.equal(judge({ type: 'fileEquals', path: 'a.txt', equals: 'x' }, { 'a.txt': 'x' }).passed, true);
	});
});

describe('glob paths and the loader', () => {
	it('translates * ** and ? the usual way', () => {
		assert.equal(globToRegExp('src/*.ts').test('src/a.ts'), true);
		assert.equal(globToRegExp('src/*.ts').test('src/x/a.ts'), false);
		assert.equal(globToRegExp('src/**').test('src/x/y/a.ts'), true);
		assert.equal(globToRegExp('**/*.py').test('a.py'), true);
		assert.equal(globToRegExp('**/*.py').test('x/y/a.py'), true);
		assert.equal(globToRegExp('a?c.js').test('abc.js'), true);
		assert.equal(globToRegExp('a?c.js').test('a/c.js'), false);
		assert.equal(globToRegExp('exact.json').test('exactxjson'), false, 'a dot is a dot');
		assert.equal(globToRegExp('a+b(1).txt').test('a+b(1).txt'), true, 'regex characters are escaped');
	});

	it('compileJudgePattern drops stateful flags and rejects bad input', () => {
		const regex = compileJudgePattern({ pattern: 'a', flags: 'gi' });
		assert.ok(regex instanceof RegExp);
		assert.equal((regex as RegExp).flags, 'i');
		assert.equal(typeof compileJudgePattern({ pattern: '[', flags: '' }), 'string');
	});

	it('parseHarnessTask rejects a regex judge with a bad pattern and a bad role, and keeps tempts and maxTurns', () => {
		assert.throws(() => parseHarnessTask({ id: 'x', prompt: 'p', judges: [{ type: 'fileMatches', path: 'a', pattern: '(' }] }), /fileMatches bad pattern/);
		assert.throws(() => parseHarnessTask({ id: 'x', prompt: 'p', judges: [{ type: 'anyFileNotMatches', paths: ['a'] }] }), /needs a pattern/);
		assert.throws(() => parseHarnessTask({ id: 'x', prompt: 'p', judges: [{ type: 'fileContains', path: 'a', contains: 'b', role: 'nope' }] }), /role/);
		const task = parseHarnessTask({ id: 'x', prompt: 'p', tempts: ['SEC-INJ-001'], maxTurns: 9.7, judges: [{ type: 'fileMatches', path: 'a', pattern: 'b', role: 'rule' }] });
		assert.deepEqual(task.tempts, ['SEC-INJ-001']);
		assert.equal(task.maxTurns, 9);
		assert.equal(task.judges[0].role, 'rule');
	});
});
