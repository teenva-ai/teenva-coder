/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { planFilePath } from '../../../../../teenva-agent/src/workspace-state.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const state: { apiKey: string | undefined; boost: boolean | undefined } = { apiKey: 'test-key', boost: undefined };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			getConfiguration: () => ({
				get: (key: string) => key === 'teenva.agent.backendBoost' ? state.boost : undefined,
			}),
		},
		commands: {
			registerCommand: () => ({ dispose() { } }),
			executeCommand: async () => state.apiKey ? { url: 'https://example.invalid/api/v1/chat/completions', apiKey: state.apiKey } : undefined,
		},
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { setKnowledgeService } from '../../../../../teenva-agent/src/knowledge/service.ts';
import { resetCodeIndexSyncForTests, repoIdFor } from './codeIndexSync';
import { resetKnowledgePackForTests } from './knowledgePack';
import {
	backendOverviewNotes,
	flushBackendPlans,
	getBackendBoost,
	observeBackendToolResult,
	setBackendBoostForTests,
	firstCardHint,
	resetLocalErrorGuidance,
	setLocalErrorGuidance,
	teenvaBackendBoostEnabled,
	teenvaBackendTurnText,
} from './teenvaBackend';

const TASK = 'Add a retry with exponential backoff to the payment webhook handler and cover it with tests';
const FEATURES = { knowledge: true, requirements: true, plans: true, project_overview: true, error_signatures: true };

interface Call { url: string; body: Record<string, unknown> }

function stubBackend(handler: (path: string, body: Record<string, unknown>) => unknown | Promise<unknown>): Call[] {
	const calls: Call[] = [];
	vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		const call: Call = { url: String(url), body: init?.body ? JSON.parse(String(init.body)) : {} };
		calls.push(call);
		const route = call.url.replace(/^.*\/api\/v1/, '');
		const payload = route === '/agent-tools/capabilities' ? { version: 1, features: FEATURES } : await handler(route, call.body);
		return payload === undefined
			? new Response('{}', { status: 503 })
			: new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
	}));
	return calls;
}

const feature = (calls: Call[], suffix: string) => calls.filter(call => call.url.endsWith(suffix));

let root: string;

beforeEach(async () => {
	state.apiKey = 'test-key';
	state.boost = undefined;
	delete process.env.TEENVA_BACKEND_BOOST;
	resetCodeIndexSyncForTests();
	setBackendBoostForTests(undefined);
	setLocalErrorGuidance(undefined);
	root = await mkdtemp(path.join(tmpdir(), 'teenva-backend-'));
});

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	setBackendBoostForTests(undefined);
	await rm(root, { recursive: true, force: true });
});

const turn = (extra: Partial<Parameters<typeof teenvaBackendTurnText>[0]> = {}) =>
	teenvaBackendTurnText({ root, query: TASK, modeName: 'agent', historyLength: 0, sessionKey: 's1', ...extra });

describe('the switch', () => {
	test('on by default; the setting turns it off; the env override wins', () => {
		expect(teenvaBackendBoostEnabled()).toBe(true);
		state.boost = false;
		expect(teenvaBackendBoostEnabled()).toBe(false);
		state.boost = true;
		process.env.TEENVA_BACKEND_BOOST = 'off';
		expect(teenvaBackendBoostEnabled()).toBe(false);
		process.env.TEENVA_BACKEND_BOOST = 'on';
		expect(teenvaBackendBoostEnabled()).toBe(true);
	});

	test('getBackendBoost is one lazily created singleton and follows the switch', async () => {
		const calls = stubBackend(() => ({}));
		expect(getBackendBoost()).toBe(getBackendBoost());
		expect(await getBackendBoost().has('plans')).toBe(true);
		state.boost = false;
		expect(await getBackendBoost().has('plans')).toBe(false);
		expect(calls).toHaveLength(1);
	});
});

describe('turn context', () => {
	test('backend on: a new task gets the requirements block (one request per task, however many rounds)', async () => {
		const calls = stubBackend(route => route === '/agent-tools/requirements'
			? { goal: 'Retry webhooks', acceptance_criteria: ['3 attempts'], open_questions: ['Which codes?'], risks: [] }
			: undefined);
		const first = await turn();
		expect(first).toContain('# Requirements the server extracted');
		expect(first).toContain('Retry webhooks');
		expect(first.length).toBeLessThanOrEqual(1_200);
		await turn();
		await turn();
		expect(feature(calls, '/requirements')).toHaveLength(1);
	});

	test('what is sent is redacted', async () => {
		const calls = stubBackend(() => ({ goal: 'g', acceptance_criteria: ['a'], open_questions: [] }));
		await turn({ query: `${TASK} using password=hunter2hunter2 for the sandbox` });
		expect(JSON.stringify(feature(calls, '/requirements'))).not.toContain('hunter2');
	});

	test('setting off: no request of any kind', async () => {
		state.boost = false;
		const calls = stubBackend(() => ({ goal: 'g', acceptance_criteria: ['a'], open_questions: [] }));
		expect(await turn()).toBe('');
		expect(calls).toHaveLength(0);
	});

	test('env override off: no request of any kind', async () => {
		process.env.TEENVA_BACKEND_BOOST = 'off';
		const calls = stubBackend(() => ({ goal: 'g', acceptance_criteria: ['a'], open_questions: [] }));
		expect(await turn()).toBe('');
		expect(calls).toHaveLength(0);
	});

	test('signed out: nothing injected and nothing sent', async () => {
		state.apiKey = undefined;
		const calls = stubBackend(() => ({ goal: 'g', acceptance_criteria: ['a'], open_questions: [] }));
		expect(await turn()).toBe('');
		expect(calls).toHaveLength(0);
	});

	test('ask mode, questions, short messages and continuations never call the server', async () => {
		const calls = stubBackend(() => ({ goal: 'g', acceptance_criteria: ['a'], open_questions: [] }));
		expect(await turn({ modeName: 'Ask' })).toBe('');
		expect(await turn({ query: 'How does the webhook handler decide when to give up on a delivery?' })).toBe('');
		expect(await turn({ query: 'ok go on' })).toBe('');
		expect(await turn({ isContinuation: true })).toBe('');
		expect(feature(calls, '/requirements')).toHaveLength(0);
	});

	test('the server answering with an error or nothing adds nothing', async () => {
		stubBackend(() => undefined);
		expect(await turn()).toBe('');
	});

	test('a slow server holds the first render for at most 6 seconds', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => String(url).endsWith('/capabilities')
			? new Response(JSON.stringify({ version: 1, features: FEATURES }), { status: 200 })
			: new Promise<Response>(() => undefined)));
		let done = false;
		const pending = turn().then(text => { done = true; return text; });
		await vi.advanceTimersByTimeAsync(5_900);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(200);
		expect(await pending).toBe('');
		expect(done).toBe(true);
	});

	test('an unfinished plan from a local file is offered on a new conversation only, offline and without an account', async () => {
		state.apiKey = undefined;
		await mkdir(path.join(root, '.teenva'), { recursive: true });
		await writeFile(planFilePath(root), JSON.stringify({
			version: 1, title: 'Plan: retries', updated_at: 10,
			steps: [{ id: '1', text: 'Add helper', status: 'done' }, { id: '2', text: 'Wire handler', status: 'pending' }],
		}));
		const calls = stubBackend(() => undefined);
		const text = await turn({ query: 'hi' });
		expect(text).toContain('# Unfinished plan from a previous session');
		expect(text).toContain('[pending] Wire handler');
		expect(await turn({ query: 'hi', historyLength: 2 })).toBe('');
		expect(calls).toHaveLength(0);
	});

	test('the stored plan is read once per session even when the plan changes during the turn', async () => {
		const calls = stubBackend(route => route === '/agent-tools/plans/get'
			? { plan: { plan_id: 'srv', revision: 1, title: 'Server plan', updated_at: 2_000_000_000, steps: [{ id: '1', text: 'Server step', status: 'in_progress' }] } }
			: undefined);
		expect(await turn({ query: 'hi' })).toContain('Server step');
		expect(await turn({ query: 'hi' })).toContain('Server step');
		expect(feature(calls, '/plans/get')).toHaveLength(1);
	});
});

describe('project overview notes', () => {
	test('fetched once an hour and only fills what the local graph lacks; empty when the switch is off', async () => {
		const calls = stubBackend(route => route === '/agent-tools/project-overview'
			? { exists: true, modules: [], entrypoints: [], hubs: [], stack: ['TypeScript'], summary: 'A web app.', summary_status: 'ready', updated_at: 1 }
			: undefined);
		const notes = await backendOverviewNotes(root, { hasGraph: true, hasSummary: false });
		expect(notes).toEqual(['Stack (from the Teenva backend): TypeScript', 'Summary (from the Teenva backend): A web app.']);
		expect(await backendOverviewNotes(root, { hasGraph: true, hasSummary: true })).toEqual(['Stack (from the Teenva backend): TypeScript']);
		expect(feature(calls, '/project-overview')).toHaveLength(1);
		state.boost = false;
		expect(await backendOverviewNotes(root, { hasGraph: true, hasSummary: false })).toEqual([]);
	});

	test('signed out: no notes, no request', async () => {
		state.apiKey = undefined;
		const calls = stubBackend(() => undefined);
		expect(await backendOverviewNotes(root, { hasGraph: false, hasSummary: false })).toEqual([]);
		expect(calls).toHaveLength(0);
	});
});

describe('tool results', () => {
	const todo = (status: string) => ({ name: 'manage_todo_list', arguments: JSON.stringify({ todoList: [{ id: 1, title: 'Wire handler', status }] }), text: 'Successfully wrote todo list', failed: false });

	test('a todo change is saved to .teenva/plan.json and, signed in, to the backend', async () => {
		const calls = stubBackend(route => route === '/agent-tools/plans/save' ? { plan_id: 'p9', revision: 1 } : undefined);
		expect(await observeBackendToolResult('s1', root, todo('in-progress'))).toBeUndefined();
		await flushBackendPlans();
		const saved = feature(calls, '/plans/save');
		expect(saved).toHaveLength(1);
		expect(saved[0].body.repo_id).toBe(repoIdFor(root));
		const local = JSON.parse(await readFile(planFilePath(root), 'utf8')) as { steps: Array<{ status: string }> };
		expect(local.steps[0].status).toBe('in_progress');
	});

	test('signed out: the plan is still written locally, with no request', async () => {
		state.apiKey = undefined;
		const calls = stubBackend(() => undefined);
		await observeBackendToolResult('s1', root, todo('not-started'));
		await flushBackendPlans();
		expect(calls).toHaveLength(0);
		expect(JSON.parse(await readFile(planFilePath(root), 'utf8')).steps).toHaveLength(1);
	});

	test('the hint for a repeated failure comes from the backend once, or from the local guidance when signed out', async () => {
		const run = (text: string) => observeBackendToolResult('s1', root, { name: 'run_in_terminal', arguments: JSON.stringify({ command: 'npm test' }), text, failed: true });
		stubBackend(route => route === '/agent-tools/error-signatures/lookup'
			? { matches: [{ signature: 'x', title: 'Missing module', cause: 'c', fix: 'Run npm install.', source: 's', score: 1 }] }
			: undefined);
		await run('Error: Cannot find module "a"');
		expect(await run('Error: Cannot find module "b"')).toContain('Known fix (Teenva): Missing module: Run npm install.');
		expect(await run('Error: Cannot find module "c"')).toBeUndefined();

		state.apiKey = undefined;
		setBackendBoostForTests(undefined);
		setLocalErrorGuidance(() => ({ title: 'Local', fix: 'Reinstall dependencies.' }));
		const out = (text: string) => observeBackendToolResult('s2', root, { name: 'run_in_terminal', arguments: JSON.stringify({ command: 'npm test' }), text, failed: true });
		await out('Error: ECONNREFUSED 127.0.0.1:5432');
		expect(await out('Error: ECONNREFUSED 127.0.0.1:5433')).toBe('Known fix: Local: Reinstall dependencies. Use it only if it matches this error.');
	});

	test('the default local guidance is the bundled pack debugging rules, trimmed to the best match', async () => {
		state.apiKey = undefined;
		setKnowledgeService(undefined);
		resetKnowledgePackForTests();
		resetLocalErrorGuidance();
		const out = (text: string) => observeBackendToolResult('s3', root, { name: 'run_in_terminal', arguments: JSON.stringify({ command: 'node app.js' }), text, failed: true });
		await out('Error: connect ECONNREFUSED 127.0.0.1:5432 connection refused');
		const hint = await out('Error: connect ECONNREFUSED 127.0.0.1:5433 connection refused');
		expect(hint).toMatch(/Known fix: \[DBG-NET-001\]/);
		expect(hint).not.toContain('Best practices for');
		expect(hint).not.toContain('source:');
	});

	test('firstCardHint keeps one card and drops the header, footer and source', () => {
		const formatted = 'Best practices for "x":\n[a-1] Title A\n  line one\n  line two\n  source: s/a.md\n[b-2] Title B\n  other\nApply to the user\'s code only where it fits.';
		expect(firstCardHint(formatted)).toBe('[a-1] Title A line one line two');
		expect(firstCardHint(undefined)).toBeUndefined();
		expect(firstCardHint('nothing useful')).toBeUndefined();
	});
});
