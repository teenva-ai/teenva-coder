import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { MEMORY_PATH, readMemories, readMemoriesForTask, selectMemories } from '../src/memories.ts';

const ROOT = '/ws';

function bigMemories(): string {
	const lines = ['# Notes'];
	for (let i = 0; i < 260; i++) {
		lines.push(`- filler fact number ${i} about unrelated module${i}`);
	}
	lines.splice(250, 0, '- The payment webhook lives in src/billing/stripeWebhook.ts and retries three times');
	lines.splice(120, 0, '- NEVER commit directly to main');
	return lines.join('\n');
}

describe('selectMemories (6.10.F3)', () => {
	afterEach(() => {
		delete process.env.TEENVA_MEMORY_RANK;
	});

	it('is unchanged without a query or when everything fits', () => {
		const small = '# A\n- one\n- two\n';
		assert.equal(selectMemories(small, 'anything'), small.trim());
		assert.equal(selectMemories(bigMemories(), undefined, { maxLines: 20 }), bigMemories().split('\n').slice(0, 200).join('\n').trim());
		assert.equal(selectMemories(bigMemories(), '   ', { maxLines: 20 }), bigMemories().split('\n').slice(0, 200).join('\n').trim());
	});

	it('keeps the line that matches the task even past line 200, and a footer for the rest', () => {
		const out = selectMemories(bigMemories(), 'fix the retry bug in stripeWebhook.ts', { maxLines: 20 });
		assert.match(out, /stripeWebhook\.ts/);
		assert.match(out, /\(\d+ more memories omitted; read \.teenva\/memories\.md for all\)$/);
		assert.ok(out.split('\n').length <= 20);
	});

	it('always keeps pinned lines (never/always/must/important)', () => {
		const out = selectMemories(bigMemories(), 'stripe webhook', { maxLines: 10 });
		assert.match(out, /NEVER commit directly to main/);
		assert.match(out, /stripeWebhook/);
	});

	it('keeps original order, headings and respects the char budget', () => {
		const out = selectMemories(bigMemories(), 'filler fact number 10 module10', { maxChars: 400 });
		assert.ok(out.length <= 400, `${out.length}`);
		assert.ok(out.startsWith('# Notes\n'));
		const kept = out.split('\n').filter((line) => line.startsWith('- ')).map((line) => bigMemories().split('\n').indexOf(line)).filter((n) => n >= 0);
		assert.deepEqual(kept, [...kept].sort((a, b) => a - b));
	});

	it('prefers newer lines when nothing matches the query', () => {
		const out = selectMemories(bigMemories(), 'zzz qqq', { maxLines: 8 });
		assert.match(out, /filler fact number 259/);
		assert.doesNotMatch(out, /filler fact number 0 /);
	});

	it('TEENVA_MEMORY_RANK=0 restores first-200-lines behaviour', async () => {
		process.env.TEENVA_MEMORY_RANK = '0';
		assert.equal(selectMemories(bigMemories(), 'stripeWebhook', { maxLines: 20 }), bigMemories().split('\n').slice(0, 200).join('\n').trim());
		const host = new MemoryHost(ROOT);
		host.files.set(`${ROOT}/${MEMORY_PATH}`, bigMemories());
		assert.equal(await readMemoriesForTask(host, 'stripeWebhook'), await readMemories(host));
	});

	it('readMemoriesForTask ranks over the whole file', async () => {
		const host = new MemoryHost(ROOT);
		assert.equal(await readMemoriesForTask(host, 'x'), undefined);
		host.files.set(`${ROOT}/${MEMORY_PATH}`, bigMemories());
		const plain = await readMemories(host);
		assert.doesNotMatch(plain ?? '', /stripeWebhook/);
		const ranked = await readMemoriesForTask(host, 'stripeWebhook retries', { maxChars: 1500 });
		assert.match(ranked ?? '', /stripeWebhook/);
		assert.ok((ranked ?? '').length <= 1500);
	});
});
