import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estimateTokens, hitExcerpt, packContext, type OutlineLine } from '../src/code-index/context-pack.ts';
import type { CodeIndexHit } from '../src/code-index/store.ts';

/** A fake file system: each file is `lines` numbered lines of `<path> line N`, with optional overrides. */
function files(spec: Record<string, number | string[]>) {
	const lookup = new Map<string, string[]>();
	for (const [name, value] of Object.entries(spec)) {
		lookup.set(name, Array.isArray(value) ? value : Array.from({ length: value }, (_, index) => `${name} line ${index + 1}`));
	}
	const calls: string[] = [];
	const readSpan = (path: string, start: number, end: number): string | undefined => {
		calls.push(`${path}:${start}-${end}`);
		const lines = lookup.get(path);
		if (!lines) {
			return undefined;
		}
		return lines.slice(start - 1, end).join('\n');
	};
	return { readSpan, calls };
}

function hit(path: string, startLine: number, extra: Partial<CodeIndexHit> = {}): CodeIndexHit {
	return { path, symbol: extra.symbol ?? `sym${startLine}`, startLine, text: extra.text ?? `sym${startLine}`, lane: 'fts', score: 1, ...extra };
}

describe('packContext', () => {
	it('returns nothing for an empty budget or no hits', () => {
		const fs = files({ 'a.ts': 20 });
		assert.equal(packContext([hit('a.ts', 1, { endLine: 5 })], { tokenBudget: 0, readSpan: fs.readSpan }).text, '');
		assert.equal(packContext([], { tokenBudget: 1000, readSpan: fs.readSpan }).text, '');
	});

	it('prints real numbered source for the span, using endLine', () => {
		const fs = files({ 'src/a.ts': 30 });
		const result = packContext([hit('src/a.ts', 5, { endLine: 8, symbol: 'alpha' })], { tokenBudget: 2000, readSpan: fs.readSpan });
		assert.match(result.text, /### src\/a\.ts/);
		assert.match(result.text, /-- L5-L8 alpha/);
		assert.match(result.text, /\n5\| src\/a\.ts line 5/);
		assert.match(result.text, /\n8\| src\/a\.ts line 8/);
		assert.doesNotMatch(result.text, /line 9/);
		assert.deepEqual(result.files, [{ path: 'src/a.ts', ranges: [[5, 8]] }]);
		assert.deepEqual(fs.calls, ['src/a.ts:5-8']);
	});

	it('orders files by best rank, snippets by line, and groups per file header', () => {
		const fs = files({ 'a.ts': 60, 'b.ts': 60 });
		const hits = [
			hit('b.ts', 40, { endLine: 42, symbol: 'bestB' }),
			hit('a.ts', 30, { endLine: 32, symbol: 'midA' }),
			hit('b.ts', 10, { endLine: 12, symbol: 'earlyB' }),
			hit('a.ts', 5, { endLine: 6, symbol: 'lateRankA' }),
		];
		const result = packContext(hits, { tokenBudget: 4000, readSpan: fs.readSpan });
		const text = result.text;
		assert.equal(text.match(/### /g)?.length, 2);
		assert.ok(text.indexOf('### b.ts') < text.indexOf('### a.ts'), 'best-ranked file first');
		assert.ok(text.indexOf('earlyB') < text.indexOf('bestB'), 'line order inside a file');
		assert.ok(text.indexOf('lateRankA') < text.indexOf('midA'), 'line order inside a file');
		assert.deepEqual(result.files.map(file => file.path), ['b.ts', 'a.ts']);
	});

	it('merges overlapping and containing spans into one snippet and reads the source once', () => {
		const fs = files({ 'a.ts': 100 });
		const hits = [
			hit('a.ts', 20, { endLine: 30, symbol: 'child' }),
			hit('a.ts', 10, { endLine: 50, symbol: 'parent', lane: 'parent' }),
			hit('a.ts', 20, { endLine: 30, symbol: 'child' }),
		];
		const result = packContext(hits, { tokenBudget: 4000, readSpan: fs.readSpan });
		assert.equal(result.snippets.length, 1);
		assert.equal(result.snippets[0].startLine, 10);
		assert.equal(result.snippets[0].endLine, 50);
		assert.equal(result.text.match(/(^|\n)\s*25\| /g)?.length, 1, 'no line printed twice');
		assert.deepEqual(fs.calls, ['a.ts:10-50']);
		// The direct hit labels the merged snippet, so no "indirect" reason is shown.
		assert.match(result.text, /-- L10-L50 child/);
		assert.doesNotMatch(result.text, /enclosing body/);
	});

	it('shows a reason for hits reached indirectly', () => {
		const fs = files({ 'a.ts': 50, 'b.ts': 50 });
		const hits = [
			hit('a.ts', 1, { endLine: 3, symbol: 'direct' }),
			hit('b.ts', 4, { endLine: 8, symbol: 'helper', lane: 'parent' }),
			hit('c.ts', 1, { endLine: 4, symbol: 'checks', reason: 'test of src/a.ts' }),
		];
		const withC = files({ 'a.ts': 50, 'b.ts': 50, 'c.ts': 50 });
		const result = packContext(hits, { tokenBudget: 4000, readSpan: withC.readSpan });
		assert.match(result.text, /-- L4-L8 helper \(enclosing body of helper\)/);
		assert.match(result.text, /-- L1-L4 checks \(test of src\/a\.ts\)/);
		assert.doesNotMatch(result.text.split('### b.ts')[0], /\(/);
		assert.ok(fs.readSpan);
	});

	it('never exceeds the token budget, for many budgets', () => {
		const fs = files({ 'a.ts': 400, 'b.ts': 400, 'c.ts': 400 });
		const hits = [
			hit('a.ts', 100, { endLine: 300 }),
			hit('b.ts', 10, { endLine: 200 }),
			hit('c.ts', 50, { endLine: 120 }),
			hit('a.ts', 350, { endLine: 360 }),
		];
		for (const budget of [30, 60, 120, 250, 500, 1000, 3000]) {
			const result = packContext(hits, { tokenBudget: budget, readSpan: fs.readSpan });
			assert.ok(result.tokens <= budget, `budget ${budget}: used ${result.tokens}`);
			assert.equal(result.tokens, estimateTokens(result.text));
		}
	});

	it('spends the budget best-first and drops what does not fit', () => {
		const fs = files({ 'best.ts': 200, 'worst.ts': 200 });
		const hits = [hit('best.ts', 1, { endLine: 60, symbol: 'best' }), hit('worst.ts', 1, { endLine: 60, symbol: 'worst' })];
		// Enough for roughly one 60-line snippet.
		const result = packContext(hits, { tokenBudget: 650, readSpan: fs.readSpan });
		assert.match(result.text, /### best\.ts/);
		assert.equal(result.files[0].path, 'best.ts');
		assert.ok(result.truncated);
	});

	it('truncates a long span around the match with an explicit omitted-lines marker and never cuts mid-line', () => {
		const tail = '; // padding to give each line some real width';
		const lines = Array.from({ length: 300 }, (_, index) => `const value${index + 1} = compute(${index + 1})${tail}`);
		const fs = files({ 'big.ts': lines });
		const hits = [
			hit('big.ts', 200, { endLine: 201, symbol: 'target' }),
			hit('big.ts', 100, { endLine: 300, symbol: 'enclosing', lane: 'parent' }),
		];
		const result = packContext(hits, { tokenBudget: 600, readSpan: fs.readSpan });
		assert.match(result.text, /\.\.\. \d+ lines? omitted/);
		assert.match(result.text, /(^|\n)200\| const value200 = compute\(200\)/, 'match line is kept');
		const snippet = result.snippets[0];
		assert.ok(snippet.omittedLines > 0);
		const printedLines = result.text.split('\n').filter(line => /^\s*\d+\| /.test(line));
		for (const line of printedLines) {
			assert.ok(line.endsWith(tail), `whole line only: ${line}`);
		}
		// The declaration line stays visible when the window starts below it.
		assert.match(result.text, /(^|\n)100\| const value100/);
		assert.equal(printedLines.length + snippet.omittedLines, 201, 'printed + omitted = whole span');
		const markers = result.text.match(/\.\.\. (\d+) lines? omitted/g) ?? [];
		assert.equal(markers.reduce((sum, marker) => sum + Number(/\d+/.exec(marker)![0]), 0), snippet.omittedLines);
		assert.ok(result.tokens <= 600);
	});

	it('caps a snippet at maxSnippetLines even when the budget is large', () => {
		const fs = files({ 'big.ts': 500 });
		const result = packContext([hit('big.ts', 100, { endLine: 400 })], { tokenBudget: 20000, readSpan: fs.readSpan, maxSnippetLines: 30 });
		assert.ok(result.text.split('\n').filter(line => /^\s*\d+\| /.test(line)).length <= 30);
		assert.match(result.text, /lines omitted/);
	});

	it('adds a signatures-only section for related files that did not fit', () => {
		const fs = files({ 'main.ts': 400, 'rel.ts': ['export function relHelper(a: number): number {', '  return a;', '}'] });
		const outline = (path: string): OutlineLine[] | undefined => path === 'rel.ts'
			? [{ startLine: 1, text: 'export function relHelper(a: number): number' }, { startLine: 9, text: 'export const RELATED = 1' }]
			: undefined;
		const hits = [
			hit('main.ts', 1, { endLine: 380, symbol: 'main' }),
			hit('rel.ts', 1, { lane: 'related', symbol: './rel', text: 'imports ./rel -> rel.ts', reason: 'imported by main.ts' }),
		];
		const result = packContext(hits, { tokenBudget: 800, readSpan: fs.readSpan, outline });
		assert.match(result.text, /## Related files \(signatures only\)/);
		assert.match(result.text, /- rel\.ts \(imported by main\.ts\)/);
		assert.match(result.text, /L1 export function relHelper/);
		assert.deepEqual(result.signatureFiles, ['rel.ts']);
		assert.ok(result.tokens <= 800);
		assert.ok(result.text.indexOf('### main.ts') < result.text.indexOf('## Related'));
	});

	it('uses the declaration line as the signature when no outline is supplied', () => {
		const fs = files({ 'x.ts': ['export class Widget {', '  run() {}', '}'], 'a.ts': 400 });
		const hits = [hit('a.ts', 1, { endLine: 380 }), hit('x.ts', 1, { lane: 'graph', symbol: 'Widget', text: 'imported by a.ts' })];
		const result = packContext(hits, { tokenBudget: 700, readSpan: fs.readSpan });
		assert.deepEqual(result.signatureFiles, ['x.ts']);
	});

	it('falls back to chunk text when the host cannot read the file, and drops hits with nothing to show', () => {
		const fs = files({});
		const hits = [
			hit('gone.ts', 3, { text: 'function a() {\n  return 1;\n}', symbol: 'a' }),
			hit('nowhere.ts', 1, { text: 'sym', symbol: 'b', endLine: 4 }),
		];
		const result = packContext(hits, { tokenBudget: 1000, readSpan: fs.readSpan });
		assert.match(result.text, /3\| function a\(\) \{/);
		assert.doesNotMatch(result.text, /### nowhere\.ts/);
	});

	it('does not print a span twice when hits from different lanes repeat', () => {
		const fs = files({ 'a.ts': 60 });
		const hits = [
			hit('a.ts', 10, { endLine: 20, lane: 'symbol' }),
			hit('a.ts', 10, { endLine: 20, lane: 'fts' }),
			hit('a.ts', 12, { endLine: 14, lane: 'neural' }),
		];
		const result = packContext(hits, { tokenBudget: 2000, readSpan: fs.readSpan });
		assert.equal(result.snippets.length, 1);
		assert.equal(result.text.match(/(^|\n)\s*12\| /g)?.length, 1);
	});
});

describe('hitExcerpt', () => {
	it('keeps whole lines within the limits', () => {
		const text = '\n\nline one\nline two\nline three\nline four';
		assert.equal(hitExcerpt(text, 2, 200), 'line one\nline two');
		assert.equal(hitExcerpt(text, 10, 12), 'line one');
	});
});
