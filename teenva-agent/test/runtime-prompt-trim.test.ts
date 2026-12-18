import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { runAgent } from '../src/runtime.ts';
import type { ModelClient, ModelRequest, ModelResponse } from '../src/types.ts';

const profile = { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };
const OFF = { review: false, requirements: false, verify: false, readBeforeEdit: false, referencesBeforeChange: false };

const repoMap = [
	'REPO MAP',
	...Array.from({ length: 400 }, (_, index) => `src/module${index}/file${index}.ts  export function thing${index}()`),
].join('\n');

async function systemPromptFor(userMessage: string, extra: { mode?: 'agent' | 'plan'; isChild?: boolean } = {}): Promise<string> {
	const seen: string[] = [];
	const model: ModelClient = {
		async complete(request: ModelRequest): Promise<ModelResponse> {
			seen.push(request.system);
			return { text: 'done', toolCalls: [] } as ModelResponse;
		},
	} as ModelClient;
	await runAgent({
		profile,
		host: new MemoryHost('/work'),
		mode: extra.mode ?? 'agent',
		isChild: extra.isChild,
		userMessage,
		model,
		repoMap,
		backoff: async () => {},
		harnessTools: true,
		approve: async () => true,
		maxTurns: 1,
		guards: OFF,
	});
	return seen[0] ?? '';
}

describe('standalone runtime prompt trim (6.2.F3)', () => {
	it('sends a smaller prompt for a narrow fix than for an open-ended request', async () => {
		const small = await systemPromptFor('Fix the typo in src/module3/file3.ts');
		const open = await systemPromptFor('Implement a new caching layer across the whole project and refactor the modules');
		assert.ok(small.length > 0 && open.length > 0);
		assert.ok(small.length < open.length * 0.8, `small ${small.length} vs open ${open.length}`);
	});

	it('keeps the full prompt in plan mode and for sub-agents', async () => {
		const open = await systemPromptFor('Implement a new caching layer across the whole project and refactor the modules');
		const plan = await systemPromptFor('Fix the typo in src/module3/file3.ts', { mode: 'plan' });
		const child = await systemPromptFor('Fix the typo in src/module3/file3.ts', { isChild: true });
		assert.ok(plan.length >= open.length * 0.9, `plan ${plan.length} vs open ${open.length}`);
		assert.ok(child.length >= open.length * 0.9, `child ${child.length} vs open ${open.length}`);
	});
});

async function toolNamesFor(userMessage: string, extra: { mode?: 'agent' | 'plan'; isChild?: boolean } = {}): Promise<string[]> {
	let names: string[] = [];
	const model: ModelClient = {
		async complete(request: ModelRequest): Promise<ModelResponse> {
			names = request.tools.map(tool => tool.name);
			return { text: 'done', toolCalls: [] } as ModelResponse;
		},
	} as ModelClient;
	await runAgent({
		profile,
		host: new MemoryHost('/work'),
		mode: extra.mode ?? 'agent',
		isChild: extra.isChild,
		userMessage,
		model,
		backoff: async () => {},
		approve: async () => true,
		maxTurns: 1,
		guards: OFF,
	});
	return names;
}

describe('standalone runtime tool trim for small tasks (P0-B.7.F2)', () => {
	it('leaves out wide-work tool schemas for a narrow fix and keeps the core ones', async () => {
		const small = await toolNamesFor('Fix the typo in src/module3/file3.ts');
		for (const name of ['best_of_n', 'resume_task', 'interrupt_task', 'create_pull_request', 'fetch_url', 'web_search', 'ocr_image', 'transcribe_audio', 'speak']) {
			assert.ok(!small.includes(name), `${name} should be left out`);
		}
		for (const name of ['search', 'run_tests', 'todo_write', 'finish', 'ask_user', 'remember', 'task', 'apply_task_patch']) {
			assert.ok(small.includes(name), `${name} should stay`);
		}
	});

	it('keeps every tool for an open-ended request, plan mode and sub-agents', async () => {
		const open = await toolNamesFor('Implement a new caching layer across the whole project and refactor the modules');
		assert.ok(open.includes('best_of_n') && open.includes('fetch_url') && open.includes('create_pull_request'));
		assert.ok((await toolNamesFor('Fix the typo in src/a.ts', { mode: 'plan' })).includes('fetch_url'));
		assert.ok((await toolNamesFor('Fix the typo in src/a.ts', { isChild: true })).includes('fetch_url'));
	});

	it('brings tools back when the request names them', async () => {
		assert.ok((await toolNamesFor('Fix the bug in src/a.ts, then open a pull request')).includes('create_pull_request'));
		assert.ok((await toolNamesFor('Fix the bug in src/a.ts described at https://example.com/x')).includes('fetch_url'));
		assert.ok((await toolNamesFor('Fix the bug in src/a.ts, try best of 3 variants')).includes('best_of_n'));
	});

	it('TEENVA_PROMPT_TRIM=0 sends every tool', async () => {
		const previous = process.env.TEENVA_PROMPT_TRIM;
		process.env.TEENVA_PROMPT_TRIM = '0';
		try {
			assert.ok((await toolNamesFor('Fix the typo in src/module3/file3.ts')).includes('best_of_n'));
		} finally {
			if (previous === undefined) {
				delete process.env.TEENVA_PROMPT_TRIM;
			} else {
				process.env.TEENVA_PROMPT_TRIM = previous;
			}
		}
	});
});
