import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runReviewerTool } from '../src/tools.ts';
import { FRESH_REVIEW_MAX_DIFF_CHARS, FRESH_REVIEW_TOOLS, freshReviewFindings, freshReviewNudge, freshReviewPrompt } from '../src/fresh-review.ts';

test('findings are read from plain, bulleted and numbered lines', () => {
	assert.deepEqual(freshReviewFindings('Here is what I found:\n[high] a.ts:3 Wrong sign. Fix: flip it.\n- [medium] b.ts:9 Missing check.\n2. **[HIGH]** c.ts:1 Lost data.'), [
		'[high] a.ts:3 Wrong sign. Fix: flip it.',
		'[medium] b.ts:9 Missing check.',
		'**[HIGH]** c.ts:1 Lost data.',
	]);
});

test('a clean review is told apart from an unusable reply', () => {
	assert.deepEqual(freshReviewFindings('No findings.'), []);
	assert.deepEqual(freshReviewFindings('**No findings**'), []);
	assert.equal(freshReviewFindings('The code looks interesting.'), undefined);
	assert.equal(freshReviewFindings(''), undefined);
	assert.equal(freshReviewFindings(undefined), undefined);
});

test('the number and length of findings are limited', () => {
	const findings = freshReviewFindings(Array.from({ length: 20 }, (_, i) => `[high] a.ts:${i} ${'x'.repeat(900)}`).join('\n')) ?? [];
	assert.equal(findings.length, 6);
	assert.ok(findings.every(line => line.length <= 301));
});

test('the prompt holds the request, the files and a cut diff, without secrets', () => {
	const key = `sk-${'a1B2'.repeat(10)}`;
	const prompt = freshReviewPrompt({ request: 'Add due dates', files: ['src/a.ts'], diff: `+const api_key = "${key}";\n${'+line\n'.repeat(FRESH_REVIEW_MAX_DIFF_CHARS)}` });
	assert.match(prompt, /Add due dates/);
	assert.match(prompt, /- src\/a\.ts/);
	assert.match(prompt, /The diff is cut here/);
	assert.ok(!prompt.includes(key));
	assert.ok(prompt.length < FRESH_REVIEW_MAX_DIFF_CHARS + 1_000);
});

test('the note asks the agent to check each finding and says it comes once', () => {
	const nudge = freshReviewNudge(5, ['[high] a.ts:3 Wrong sign.']);
	assert.match(nudge, /^Before you finish: a separate review of your 5 changed files/);
	assert.match(nudge, /- \[high\] a\.ts:3 Wrong sign\./);
	assert.match(nudge, /not be asked twice/);
});

test('the reviewer reads and searches files and can do nothing else', async () => {
	const host = new MemoryHost('/repo');
	host.files.set('/repo/user.ts', 'import { renderPill } from "./badge";\npill(role);\n');
	const ctx = { host, vision: false };
	assert.deepEqual(FRESH_REVIEW_TOOLS.map(tool => tool.name), ['read_file', 'search'], 'the server removes other names from a read-only request');
	assert.match(await runReviewerTool('read_file', { path: 'user.ts', startLine: 2, endLine: 2 }, ctx), /2\|pill\(role\)/);
	assert.match(await runReviewerTool('read_file', { filePath: 'user.ts' }, ctx), /1\|import/);
	assert.match(await runReviewerTool('search', { query: 'pill(' }, ctx), /user\.ts:2/);
	assert.match(await runReviewerTool('search', { query: '*.ts', kind: 'files' }, ctx), /user\.ts/);
	assert.match(await runReviewerTool('read_file', { path: '../secret.txt' }, ctx), /outside the workspace/);
	for (const name of ['edit', 'delete_file', 'run_terminal', 'task']) {
		assert.match(await runReviewerTool(name, { path: 'user.ts', old: 'pill', new: 'x', command: 'rm user.ts' }, ctx), /Unknown tool/);
	}
	assert.equal(host.files.size, 1);
	assert.deepEqual(host.commands, []);
});
