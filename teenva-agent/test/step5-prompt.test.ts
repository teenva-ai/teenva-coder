import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estimateTokens } from '../src/code-index/context-pack.ts';
import { buildCompactOutline, buildRepoMap, type WorkspaceListing } from '../src/context.ts';
import { LessonGuard } from '../src/lesson-guard.ts';
import { RESEARCH_TOOLS, researchToolsOnly, shortenToolDescription } from '../src/research-prompt.ts';

const listing: WorkspaceListing = {
	directories: ['src', 'apps'],
	files: Array.from({ length: 800 }, (_, index) => `apps/web/src/mod${index % 40}/file${index}.ts`).concat(['package.json', 'src/main.ts']),
	manifests: [{ path: 'package.json', content: '{"name":"demo","scripts":{"test":"node --test"}}' }],
	lockfiles: [],
	stableOrder: true,
};

describe('shorter fixed prompt', () => {
	it('keeps the compact outline near 1,500 tokens and smaller than the file tree', () => {
		const outline = buildCompactOutline(listing);
		const tree = buildRepoMap(listing);
		assert.ok(estimateTokens(outline) <= 1600, String(estimateTokens(outline)));
		assert.ok(outline.length < tree.length);
		assert.match(outline, /Top folders:/);
		assert.match(outline, /src\/main\.ts/);
		assert.doesNotMatch(outline, /^Tree:/m);
		assert.equal(buildRepoMap({ ...listing, compactOutline: true }), outline);
	});

	it('skips the model-written lesson review when no code changed', async () => {
		const guard = new LessonGuard();
		guard.setLessons([{ id: 'h', rule: 'When a request says a field name stays as it is, keep that name as the only name for the value.' }]);
		let calls = 0;
		const finished = await guard.finish(async () => {
			calls++;
			return '[]';
		}, '', 'analyze the parser');
		assert.equal(calls, 0);
		assert.equal(finished.refusal, undefined);
		guard.afterTool({ name: 'edit', input: { path: 'a.ts' } }, false);
		await guard.finish(async () => {
			calls++;
			return '[{"id":"h","verdict":"followed"}]';
		}, 'a.ts', 'rename the account fields');
		assert.equal(calls, 1);
	});

	it('gives a research subagent only the 8 read-only tools and shortens run_in_terminal', () => {
		const tools = [
			...RESEARCH_TOOLS.map(name => ({ name })),
			{ name: 'run_in_terminal' },
			{ name: 'apply_patch' },
		];
		assert.deepEqual(researchToolsOnly(tools).map(tool => tool.name), [...RESEARCH_TOOLS]);
		const short = shortenToolDescription('run_in_terminal', 'x'.repeat(4000));
		assert.ok(short.length < 200);
		assert.notEqual(short, 'x'.repeat(4000));
	});
});
