import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BrowserSession, browserToolEnabled, resolveBrowserUrl } from '../src/browser-session.ts';
import { ToolResultCache } from '../src/tool-cache.ts';
import { executeTool, type ToolContext } from '../src/tools.ts';
import { TOOL_DEFINITIONS, toolSwitchOn } from '../src/tool-definitions.ts';
import type { BrowserRequest, BrowserResult, TeenvaHost } from '../src/types.ts';

function fakePlaywright(page: Record<string, unknown>) {
	return async () => ({
		chromium: {
			async launch() {
				return {
					async newPage() { return page; },
					async close() { /* ok */ },
				};
			},
		},
	});
}

function hostWithBrowser(browserFn: (request: BrowserRequest) => Promise<BrowserResult>): TeenvaHost {
	return {
		workspaceRoot: '/ws',
		async readFile() { return ''; },
		async writeFile() { /* unused */ },
		async fileExists() { return false; },
		async listFiles() { return []; },
		async deleteFile() { /* unused */ },
		async search() { return ''; },
		async runCommand() { return { exitCode: 0, output: '' }; },
		async checkpoint() { return 'cp'; },
		async restore() { /* unused */ },
		browser: browserFn,
	};
}

function ctx(host: TeenvaHost, mode: ToolContext['mode'] = 'agent'): ToolContext {
	return {
		host,
		mode,
		vision: true,
		skills: [],
		invokedSkills: new Set(),
		filesWritten: new Set(),
		filesAtStart: new Set(),
		ignoreLints: true,
		todos: [],
		subagentModels: [],
		subagents: {} as ToolContext['subagents'],
		pendingChildren: [],
		runChild: async () => '',
		runAttempt: async () => '',
		ensureCheckpoint: async () => undefined,
		cache: new ToolResultCache(),
		mcpToolNames: new Set(),
	};
}

describe('browser session and tool', () => {
	it('resolves http(s) and workspace file paths, and refuses escapes', () => {
		assert.equal(resolveBrowserUrl('/ws', 'https://example.com/x'), 'https://example.com/x');
		assert.match(String(resolveBrowserUrl('/ws', 'index.html')), /^file:\/\//);
		assert.equal((resolveBrowserUrl('/ws', '../etc/passwd') as { error: string }).error, 'path is outside the workspace');
		assert.equal((resolveBrowserUrl('/ws', 'file:///etc/passwd') as { error: string }).error, 'file:// url is outside the workspace');
	});

	it('open and snapshot work through a fake Playwright loader', async () => {
		const page = {
			async goto() { /* ok */ },
			async click() { /* ok */ },
			async fill() { /* ok */ },
			async screenshot() { return Buffer.from('png'); },
			locator() { return { async ariaSnapshot() { return '- button "Go"'; } }; },
			async evaluate() { return ''; },
		};
		const session = new BrowserSession(fakePlaywright(page));
		assert.match((await session.run({ action: 'open', url: 'https://example.com' })).output, /^Opened /);
		assert.equal((await session.run({ action: 'snapshot' })).output, '- button "Go"');
		const shot = await session.run({ action: 'screenshot' });
		assert.ok(shot.image?.base64);
		await session.close();
	});

	it('the browser tool is gated by mode, switch and host.browser', async () => {
		delete process.env.TEENVA_BROWSER;
		assert.equal(browserToolEnabled(), true);
		assert.equal(toolSwitchOn('browser'), true);
		assert.ok(TOOL_DEFINITIONS.some(tool => tool.name === 'browser'));

		const calls: BrowserRequest[] = [];
		const host = hostWithBrowser(async request => {
			calls.push(request);
			return { output: `did ${request.action}` };
		});
		assert.equal((await executeTool('browser', { action: 'snapshot' }, ctx(host, 'ask'))).success, true);
		assert.equal((await executeTool('browser', { action: 'click', selector: 'button' }, ctx(host, 'ask'))).success, false);
		assert.equal((await executeTool('browser', { action: 'click', selector: 'button' }, ctx(host, 'agent'))).success, true);
		assert.equal(calls.at(-1)?.action, 'click');

		process.env.TEENVA_BROWSER = '0';
		try {
			assert.equal((await executeTool('browser', { action: 'snapshot' }, ctx(host))).success, false);
		} finally {
			delete process.env.TEENVA_BROWSER;
		}

		const noBrowser = hostWithBrowser(async () => ({ output: '' }));
		delete (noBrowser as { browser?: unknown }).browser;
		assert.match((await executeTool('browser', { action: 'snapshot' }, ctx(noBrowser))).output, /not available/);
	});

	it('attaches a screenshot image on success', async () => {
		const host = hostWithBrowser(async () => ({
			output: 'screenshot attached (3 bytes, image/png).',
			image: { mediaType: 'image/png', base64: 'YWJj' },
		}));
		const outcome = await executeTool('browser', { action: 'screenshot', viewport: { width: 800, height: 600 } }, ctx(host));
		assert.equal(outcome.success, true);
		assert.equal(outcome.images?.[0]?.base64, 'YWJj');
	});
});
