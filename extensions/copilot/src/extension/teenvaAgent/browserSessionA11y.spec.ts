/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, suite, test } from 'vitest';
import { AXE_RUN_SNIPPET, findAxeScriptPath } from '../../../../../teenva-agent/src/a11y.ts';
import { BrowserSession } from './browserSession';

const copilotRoot = path.resolve(__dirname, '..', '..', '..');

function fakePlaywright(page: Record<string, unknown>) {
	return async () => ({ chromium: { launch: async () => ({ newPage: async () => page, close: async () => { } }) } });
}

suite('BrowserSession a11yAudit (5.5.F2)', () => {
	test('needs an open page', async () => {
		const result = await new BrowserSession(fakePlaywright({})).a11yAudit();
		expect(result.available).toBe(false);
		expect(result.output).toContain('no page is open');
	});

	test('reports axe-core not available instead of throwing when nothing can be loaded', async () => {
		const page = {
			goto: async () => undefined,
			evaluate: async (script: string) => script === 'Boolean(window.axe)' ? false : undefined,
		};
		const session = new BrowserSession(fakePlaywright(page));
		await session.run({ action: 'open', url: 'http://localhost:1/' });
		const result = await session.a11yAudit({ axePath: '/nonexistent/axe.min.js' });
		expect(result.available).toBe(false);
		expect(result.output).toContain('axe-core not available');
	});

	test('injects axe source once and formats the runner result', async () => {
		const evaluated: string[] = [];
		const page = {
			goto: async () => undefined,
			evaluate: async (script: string) => {
				evaluated.push(script.slice(0, 40));
				if (script === 'Boolean(window.axe)') { return false; }
				if (script.startsWith('(async (tags)')) {
					return { violations: [{ id: 'image-alt', impact: 'critical', help: 'Images must have alternative text', nodes: [{ target: ['img'], html: '<img>' }] }], incomplete: 0 };
				}
				return undefined;
			},
		};
		const dir = fs.mkdtempSync(path.join(copilotRoot, '.a11y-'));
		const axe = path.join(dir, 'axe.min.js');
		fs.writeFileSync(axe, 'window.axe = {};');
		try {
			const session = new BrowserSession(fakePlaywright(page));
			await session.run({ action: 'open', url: 'http://localhost:1/' });
			const result = await session.a11yAudit({ axePath: axe, tags: ['wcag2a'] });
			expect(result.available).toBe(true);
			expect(result.output).toContain('[critical] image-alt');
			expect(result.summary?.blocking).toBe(1);
			expect(evaluated).toContain('window.axe = {};');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test('screenshot sets the viewport first when given', async () => {
		const sizes: unknown[] = [];
		const page = {
			goto: async () => undefined,
			setViewportSize: async (size: unknown) => { sizes.push(size); },
			screenshot: async () => Buffer.from('png'),
		};
		const session = new BrowserSession(fakePlaywright(page));
		await session.run({ action: 'open', url: 'http://localhost:1/' });
		const shot = await session.screenshot({ width: 375, height: 812 });
		expect(sizes).toEqual([{ width: 375, height: 812 }]);
		expect(shot.image?.mediaType).toBe('image/png');
	});

	test('real headless run finds image-alt (skipped without Playwright, Chromium or axe-core)', async ctx => {
		const axePath = findAxeScriptPath(__dirname);
		let playwright: { chromium: { launch(o: { headless: boolean }): Promise<unknown> } } | undefined;
		try {
			playwright = await import('playwright') as unknown as typeof playwright;
			const probe = await playwright!.chromium.launch({ headless: true }) as { close(): Promise<void> };
			await probe.close();
		} catch {
			playwright = undefined;
		}
		if (!axePath || !playwright) {
			ctx.skip();
			return;
		}
		const server = http.createServer((_req, res) => {
			res.setHeader('content-type', 'text/html');
			res.end('<!doctype html><html lang="en"><head><title>t</title></head><body><main><img src="/x.png"></main></body></html>');
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const session = new BrowserSession();
		try {
			const port = (server.address() as { port: number }).port;
			await session.run({ action: 'open', url: `http://127.0.0.1:${port}/` });
			const result = await session.a11yAudit();
			expect(result.available).toBe(true);
			expect(result.output).toMatch(/\[critical\] image-alt/);
		} finally {
			await session.close();
			server.close();
		}
	});
});

suite('a11y-check skill', () => {
	test('ships the axe snippet and is contributed as a built-in skill', () => {
		const skill = fs.readFileSync(path.join(copilotRoot, 'assets', 'prompts', 'skills', 'a11y-check', 'SKILL.md'), 'utf-8');
		expect(skill).toContain('name: a11y-check');
		expect(skill).toContain(AXE_RUN_SNIPPET);
		const manifest = JSON.parse(fs.readFileSync(path.join(copilotRoot, 'package.json'), 'utf-8')) as { contributes: { chatSkills: { path: string }[] } };
		expect(manifest.contributes.chatSkills.some(skill => skill.path === './assets/prompts/skills/a11y-check/SKILL.md')).toBe(true);
	});

	// run_playwright_code puts the code inside `async (page) => { ... }`, so a bare function would never be called.
	test.each(['a11y-check', 'responsive-check'])('the %s snippet runs inside run_playwright_code', async name => {
		const skill = fs.readFileSync(path.join(copilotRoot, 'assets', 'prompts', 'skills', name, 'SKILL.md'), 'utf-8');
		const code = /```js\n([\s\S]*?)\n```/.exec(skill)?.[1] ?? '';
		const calls: string[] = [];
		const page = {
			evaluate: async () => { calls.push('evaluate'); return true; },
			setViewportSize: async () => { calls.push('setViewportSize'); },
			waitForTimeout: async () => { },
		};
		const run = new Function(`return (async (page) => { ${code} });`)() as (target: unknown) => Promise<unknown>;
		await run(page);
		expect(calls).toEqual(name === 'a11y-check' ? ['evaluate', 'evaluate'] : ['setViewportSize']);
	});
});
