import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HOOK_EVENTS } from '../src/hooks.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { chunkSource, describeSearchIndex, emptyStoredIndex, LOCAL_EMBEDDER, parseStoredIndex, rankChunks, resolveSearchKind, searchIndexFromStored, serializeStoredIndex, trustedIndex, upsertStoredFile } from '../src/search-index.ts';
import { buildTabPrompt, parseTabCompletion, recentEditSummary, requestTabCompletion } from '../src/tab.ts';
import type { AgentModel, ModelProfile } from '../src/types.ts';

const profile: ModelProfile = {
	id: 'teenva-ai',
	vision: false,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

function model(complete: AgentModel['complete']): AgentModel {
	return { complete };
}

describe('search index', () => {
	it('keeps a question on lexical search until the index is trustworthy', async () => {
		const workspace = new MemoryHost('/repo');
		workspace.files.set('/repo/db.ts', 'export function openDatabase() { return 1 }\n');
		const index = {
			trustworthy: false,
			chunks: chunkSource('db.ts', 'export function openDatabase() { return 1 }\n'),
		};
		assert.match(describeSearchIndex(index), /not trustworthy/);
		assert.equal(resolveSearchKind({ query: 'where do we open the database?', index }).kind, 'lexical');

		const result = await runAgent({
			profile,
			host: workspace,
			mode: 'ask',
			backoff: async () => {},
			searchIndex: index,
			model: model(async request => {
				const tool = request.messages.find(message => message.toolCallId === 's');
				if (tool) {
					assert.match(tool.content, /Search: lexical/);
					assert.match(tool.content, /not trustworthy/);
					assert.doesNotMatch(tool.content, /Search: semantic/);
					return { text: 'found' };
				}
				return { toolCalls: [{ id: 's', name: 'search', input: { query: 'where do we open the database?', kind: 'semantic' } }] };
			}),
		});
		assert.equal(result.stopReason, 'model_stop');
	});

	it('ranks a trustworthy index for a question and leaves a literal query on lexical search', async () => {
		const workspace = new MemoryHost('/repo');
		const source = 'export function openDatabase() {\n  return pool.connect()\n}\nexport function renderIcon() {\n  return svg\n}\n';
		const index = trustedIndex(chunkSource('src/db.ts', source));
		assert.equal(index.trustworthy, true);
		assert.equal(index.embedder, LOCAL_EMBEDDER);
		assert.match(describeSearchIndex(index), /teenva-hash-v1/);
		const ranked = rankChunks('where do we open the database?', index.chunks);
		assert.equal(ranked[0]?.symbol, 'openDatabase');
		assert.equal(rankChunks('where is the flux capacitor?', index.chunks).length, 0);
		const semantic = await runAgent({
			profile,
			host: workspace,
			mode: 'ask',
			backoff: async () => {},
			searchIndex: index,
			model: model(async request => {
				const tool = request.messages.find(message => message.toolCallId === 's');
				if (tool) {
					assert.match(tool.content, /Search: semantic/);
					assert.match(tool.content, /src\/db\.ts:1: openDatabase/);
					assert.equal([...workspace.files.keys()].filter(key => !key.includes('/.teenva/')).length, 0);
					return { text: 'found' };
				}
				return { toolCalls: [{ id: 's', name: 'search', input: { query: 'where do we open the database?' } }] };
			}),
		});
		assert.equal(semantic.stopReason, 'model_stop');

		const stored = upsertStoredFile(upsertStoredFile(emptyStoredIndex(), 'src/db.ts', source), 'src/db.ts', 'export function openDatabase() {\n  return pool.connect()\n}\n');
		const roundTrip = searchIndexFromStored(parseStoredIndex(serializeStoredIndex(stored)));
		assert.equal(roundTrip.trustworthy, true);
		assert.equal(roundTrip.chunks.length, 1);
		assert.equal(roundTrip.chunks[0]?.symbol, 'openDatabase');
		assert.equal(parseStoredIndex('not json'), undefined);
		assert.equal(searchIndexFromStored(parseStoredIndex('{"embedder":"other","files":{}}'))?.trustworthy, false);

		workspace.files.set('/repo/src/db.ts', 'export function openDatabase() { return 1 }\n');
		await runAgent({
			profile,
			host: workspace,
			mode: 'ask',
			backoff: async () => {},
			searchIndex: index,
			model: model(async request => {
				const tool = request.messages.find(message => message.toolCallId === 's');
				if (tool) {
					assert.match(tool.content, /Search: lexical/);
					assert.match(tool.content, /openDatabase/);
					return { text: 'found' };
				}
				return { toolCalls: [{ id: 's', name: 'search', input: { query: 'openDatabase', kind: 'lexical' } }] };
			}),
		});

		const unrelated = trustedIndex(chunkSource('src/icon.ts', 'export function renderIcon() { return svg }\n'));
		workspace.files.set('/repo/src/db.ts', 'export function openDatabase() { return 1 }\n');
		await runAgent({
			profile,
			host: workspace,
			mode: 'ask',
			backoff: async () => {},
			searchIndex: unrelated,
			model: model(async request => {
				const tool = request.messages.find(message => message.toolCallId === 's');
				if (tool) {
					assert.match(tool.content, /no confident hit/);
					assert.match(tool.content, /No matches/);
					assert.doesNotMatch(tool.content, /Search: semantic/);
					return { text: 'found' };
				}
				return { toolCalls: [{ id: 's', name: 'search', input: { query: 'where do we open the database?' } }] };
			}),
		});
	});
});

describe('tab completion', () => {
	it('builds a short prompt from the prefix, suffix, and the last minute of edits', async () => {
		const now = 1_000_000;
		const summary = recentEditSummary([
			{ at: now - 120_000, path: 'old.ts', text: 'stale' },
			{ at: now - 5_000, path: 'db.ts', text: 'open' },
		], now);
		assert.equal(summary, 'db.ts: open');
		const prompt = buildTabPrompt({ prefix: 'function open', suffix: '\n}', recentEdits: summary });
		assert.match(prompt.system, /only the text to insert/);
		assert.match(prompt.user, /function open/);
		assert.match(prompt.user, /db\.ts: open/);
		assert.doesNotMatch(`${prompt.system}\n${prompt.user}`, /tool/);

		let body = '';
		const suggestion = await requestTabCompletion({
			url: 'https://example.test/v1/chat/completions',
			modelId: 'teenva-ai',
			apiKey: 'secret-key-value',
			prefix: 'function open',
			suffix: '\n}',
			recentEdits: summary,
			fetchImpl: async (_url, init) => {
				body = String(init?.body);
				assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer secret-key-value');
				return new Response(JSON.stringify({
					choices: [{ message: { content: '```ts\nDatabase()\n```' } }],
				}), { status: 200 });
			},
		});
		assert.equal(suggestion, 'Database()');
		assert.equal(parseTabCompletion('```ts\nDatabase()\n```'), 'Database()');
		const parsed: unknown = JSON.parse(body);
		assert.equal(typeof parsed, 'object');
		assert.equal(Object.fromEntries(Object.entries(parsed as Record<string, unknown>)).tools, undefined);
		assert.doesNotMatch(body, /secret-key-value/);
		assert.ok(HOOK_EVENTS.includes('beforeTabFileRead'));
		assert.ok(HOOK_EVENTS.includes('afterTabFileEdit'));
	});
});
