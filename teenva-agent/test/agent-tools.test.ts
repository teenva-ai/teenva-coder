import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { applyUpdate, parseApplyPatch } from '../src/apply-patch.ts';
import { createChatCompletionsModel } from '../src/chat-completions.ts';
import { DiskHost } from '../src/disk-host.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import { TerminalBook } from '../src/terminal-sessions.ts';
import type { AgentModel, Message, ModelProfile, ModelRequest, ModelResponse } from '../src/types.ts';

const profile: ModelProfile = {
	id: 'teenva-ai',
	vision: true,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

describe('apply_patch', () => {
	it('replaces one hunk and reports a miss without changing text', () => {
		const parsed = parseApplyPatch(`*** Begin Patch
*** Update File: src/app.ts
@@
 line
-old
+new
*** End Patch`);
		assert.ok(!('error' in parsed));
		if ('error' in parsed) {
			return;
		}
		const updated = applyUpdate('line\nold\n', parsed.files[0].hunks);
		assert.deepEqual(updated, { content: 'line\nnew\n' });
		const missed = applyUpdate('other\n', parsed.files[0].hunks);
		assert.ok('error' in missed);
		if ('error' in missed) {
			assert.match(missed.error, /matched 0/);
		}
	});
});

describe('image attachment', () => {
	it('sends an image read as an image_url part', async () => {
		const host = new MemoryHost('/ws');
		host.bytes.set('/ws/pic.png', Uint8Array.from([1, 2, 3, 4]));
		let toolMessage: Message | undefined;
		const result = await runAgent({
			profile,
			host,
			mode: 'agent',
			userMessage: 'look',
			backoff: async () => {},
			model: scripted(request => {
				toolMessage = request.messages.find(message => message.role === 'tool');
				if (!toolMessage) {
					return { toolCalls: [{ id: 'img', name: 'read_files', input: { files: [{ path: 'pic.png' }] } }] };
				}
				return { text: 'seen', toolCalls: [{ id: 'done', name: 'finish', input: { summary: 'seen', files: [] } }] };
			}),
		});
		assert.equal(toolMessage?.images?.[0]?.mediaType, 'image/png');
		assert.equal(toolMessage?.images?.[0]?.base64, Buffer.from([1, 2, 3, 4]).toString('base64'));
		assert.doesNotMatch(toolMessage?.content ?? '', /AQIDBA/);
		const bodies: Array<{ messages: Array<{ content: unknown }> }> = [];
		const model = createChatCompletionsModel({
			url: 'https://ai-api.teenvaai.in/api/v1/chat/completions',
			modelId: 'teenva-ai',
			vision: true,
			maxInputTokens: 128_000,
			maxOutputTokens: 16_000,
			fetchImpl: async (_input, init) => {
				bodies.push(JSON.parse(String(init?.body)));
				return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
			},
		});
		await model.complete({
			system: 's',
			messages: [toolMessage!],
			tools: [],
			modelId: 'teenva-ai',
			profile: 'parent',
		});
		const content = bodies[0].messages[1].content as Array<{ type: string; image_url?: { url: string } }>;
		assert.equal(content[1].type, 'image_url');
		assert.match(content[1].image_url?.url ?? '', /^data:image\/png;base64,/);
		assert.equal(result.stopReason, 'finish');
	});
});

describe('terminal sessions', () => {
	it('stops a command that exceeds timeout_ms', async () => {
		const book = new TerminalBook();
		const result = await book.run('sleep 5', process.cwd(), { timeoutMs: 1000 });
		assert.equal(result.exitCode, 124);
		assert.match(result.output, /stopped after 1000 ms/);
	});

	it('keeps a background command until it is killed', async () => {
		const book = new TerminalBook();
		const started = await book.run('echo ready; sleep 30', process.cwd(), { background: true });
		assert.ok(started.sessionId);
		await new Promise(resolve => setTimeout(resolve, 150));
		const read = book.read(started.sessionId!);
		assert.equal(read?.running, true);
		assert.match(read?.output ?? '', /ready/);
		book.kill(started.sessionId!);
		assert.equal(book.read(started.sessionId!), undefined);
	});
});

describe('worktrees', () => {
	it('refuses best_of_n outside a git repository', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'teenva-nowork-'));
		try {
			const host = new DiskHost(root);
			const result = await runAgent({
				profile,
				host,
				mode: 'agent',
				userMessage: 'try',
				backoff: async () => {},
				model: scripted(request => request.messages.some(message => message.role === 'tool')
					? { text: 'done' }
					: { toolCalls: [{ id: 'b', name: 'best_of_n', input: { prompt: 'note', n: 2 } }] }),
			});
			assert.match(result.messages.map(message => message.content).join('\n'), /git repository/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

function scripted(respond: (request: ModelRequest) => ModelResponse): AgentModel {
	return { complete: async request => respond(request) };
}
