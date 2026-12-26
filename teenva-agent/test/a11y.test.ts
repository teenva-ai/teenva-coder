import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	a11yAuditEnabled, AXE_DEFAULT_TAGS, AXE_PAGE_RUNNER, AXE_RUN_SNIPPET, buildAxeRunSnippet,
	findAxeScriptPath, formatAxeResults, normalizeAxeTags, runA11yAudit, summarizeAxeViolations,
} from '../src/a11y.ts';
import { A11Y_NOTE } from '../src/ui-guidance-a11y.ts';

// Hand-made recording in the shape axe-core 4.x returns.
const FIXTURE = {
	testEngine: { name: 'axe-core', version: '4.10.3' },
	url: 'http://localhost:5173/',
	passes: [{ id: 'html-has-lang' }, { id: 'document-title' }],
	incomplete: [{ id: 'color-contrast-enhanced' }],
	violations: [
		{
			id: 'color-contrast', impact: 'serious', help: 'Elements must meet minimum color contrast ratio thresholds',
			helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/color-contrast', tags: ['cat.color', 'wcag2aa'],
			nodes: [
				{ target: ['.hero > p.muted'], html: '<p class="muted">Welcome</p>', failureSummary: 'Fix any of the following: contrast 2.1:1' },
				{ target: ['footer a'], html: '<a href="/x">x</a>' },
			],
		},
		{
			id: 'image-alt', impact: 'critical', help: 'Images must have alternative text',
			nodes: [
				{ target: ['img.logo'], html: '<img class="logo" src="/logo.png">' },
				{ target: ['img.hero'], html: '<img src="/hero.png">' },
				{ target: ['.gallery > img:nth-child(1)'], html: '<img src="/a.png">' },
				{ target: ['.gallery > img:nth-child(2)'], html: '<img src="/b.png">' },
			],
		},
		{ id: 'label', impact: 'critical', help: 'Form elements must have labels', nodes: [{ target: ['#email'], html: '<input id="email">' }] },
		{ id: 'button-name', impact: 'critical', help: 'Buttons must have discernible text', nodes: [{ target: ['button.icon'], html: '<button class="icon"></button>' }] },
		{ id: 'region', impact: 'moderate', help: 'All page content should be contained by landmarks', nodes: [{ target: ['div.x'], html: '<div class="x"></div>' }] },
	],
};

test('formatAxeResults orders by impact, shows counts and at most 3 selectors', () => {
	const text = formatAxeResults(FIXTURE);
	assert.match(text, /5 violations \(3 critical, 1 serious, 1 moderate\)/);
	const order = ['image-alt', 'button-name', 'label', 'color-contrast', 'region'].map(id => text.indexOf(`] ${id}:`));
	assert.ok(order.every(index => index >= 0), text);
	assert.deepEqual([...order].sort((a, b) => a - b), order);
	// image-alt has 4 nodes; only 3 selectors are listed, the count says 4
	assert.match(text, /image-alt: Images must have alternative text \(4 elements\)/);
	assert.ok(!text.includes('nth-child(2)'));
	assert.ok(text.includes('img.logo'));
});

test('summarizeAxeViolations counts blocking impacts and incomplete checks', () => {
	const summary = summarizeAxeViolations(JSON.stringify(FIXTURE));
	assert.equal(summary.total, 5);
	assert.equal(summary.blocking, 4);
	assert.equal(summary.incomplete, 1);
	assert.equal(summary.violations[0].id, 'image-alt');
	assert.equal(summary.violations[0].nodeCount, 4);
	assert.equal(summary.violations[0].selectors.length, 3);
});

test('formatAxeResults handles the compact page result, clean pages, errors and garbage', () => {
	const compact = { url: 'x', violations: [{ id: 'label', impact: 'critical', help: 'h', nodeCount: 7, nodes: [{ target: ['#a'], html: '<input>' }] }], incomplete: 2, passes: 9 };
	assert.match(formatAxeResults(compact), /label: h \(7 elements\)/);
	assert.match(formatAxeResults({ violations: [], incomplete: 2 }), /no axe violations \(2 checks need manual review\)/);
	assert.match(formatAxeResults({ error: 'axe-core is not loaded' }), /a11y audit failed: axe-core is not loaded/);
	assert.match(formatAxeResults('not json'), /no readable axe result/);
	assert.match(formatAxeResults(null), /no readable axe result/);
	assert.equal(summarizeAxeViolations(undefined).total, 0);
});

test('formatAxeResults caps the text and says how many violations were cut', () => {
	const violations = Array.from({ length: 60 }, (_, i) => ({
		id: `rule-${i}`, impact: 'serious', help: 'A fairly long help text that explains the rule in detail. '.repeat(2),
		nodes: [{ target: [`#very-long-selector-${i} > div > span > a`] }, { target: ['b'] }, { target: ['c'] }],
	}));
	const text = formatAxeResults({ violations });
	assert.ok(text.length <= 2500, String(text.length));
	assert.match(text, /\.\.\. \d+ more violations not shown\./);
	assert.ok(formatAxeResults({ violations }, 600).length <= 600);
});

test('normalizeAxeTags keeps known tags and defaults otherwise', () => {
	assert.deepEqual(normalizeAxeTags(), [...AXE_DEFAULT_TAGS]);
	assert.deepEqual(normalizeAxeTags(['bogus', ' wcag2a ', 'wcag2a']), ['wcag2a']);
	assert.deepEqual(normalizeAxeTags(['nope']), [...AXE_DEFAULT_TAGS]);
	assert.deepEqual(AXE_DEFAULT_TAGS, ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice']);
});

test('AXE_RUN_SNIPPET parses as an async function and carries the tags', () => {
	const make = new Function(`return (${AXE_RUN_SNIPPET});`) as () => unknown;
	assert.equal(typeof make(), 'function');
	assert.match(AXE_RUN_SNIPPET, /wcag21aa/);
	assert.match(AXE_RUN_SNIPPET, /window\.axe\.run|window\.axe/);
	assert.match(AXE_RUN_SNIPPET, /cdn\.jsdelivr\.net/);
	new Function(`return (${AXE_PAGE_RUNNER});`)();
});

test('buildAxeRunSnippet: local path first, CDN only when allowed, custom tags', () => {
	const local = buildAxeRunSnippet({ axePath: '/opt/axe/axe.min.js', tags: ['wcag2a'] });
	new Function(`return (${local});`)();
	assert.ok(local.includes('"/opt/axe/axe.min.js"'));
	assert.ok(!local.includes('cdn.jsdelivr.net'));
	assert.ok(local.includes('["wcag2a"]'));
	const offline = buildAxeRunSnippet();
	new Function(`return (${offline});`)();
	assert.match(offline, /axe-core is not available/);
	assert.ok(!offline.includes('cdn.jsdelivr.net'));
});

test('the page snippet runs against a fake page without a network', async () => {
	// Fake axe on a fake window: checks the snippet wiring (load order, tags, JSON result) without axe or a browser.
	const calls: string[] = [];
	const fakeAxe = { run: async (_doc: unknown, opts: { runOnly: { values: string[] } }) => { calls.push(opts.runOnly.values.join(',')); return { violations: [{ id: 'image-alt', impact: 'critical', help: 'h', nodes: [{ target: ['img'], html: '<img>' }] }], incomplete: [], passes: [] }; } };
	const g = globalThis as unknown as Record<string, unknown>;
	g.window = { axe: fakeAxe }; g.document = {}; g.location = { href: 'http://x/' };
	try {
		const page = { evaluate: async (fn: unknown, arg?: unknown) => typeof fn === 'function' ? (fn as (a: unknown) => unknown)(arg) : undefined, addScriptTag: async () => { throw new Error('should not load'); } };
		const run = new Function(`return (${buildAxeRunSnippet({ tags: ['wcag2aa'] })});`)() as (p: unknown) => Promise<string>;
		const result = JSON.parse(await run(page));
		assert.equal(result.violations[0].id, 'image-alt');
		assert.deepEqual(calls, ['wcag2aa']);
	} finally {
		delete g.window; delete g.document; delete g.location;
	}
});

test('a11yAuditEnabled switch and the prompt note', () => {
	assert.equal(a11yAuditEnabled({}), true);
	assert.equal(a11yAuditEnabled({ TEENVA_A11Y_AUDIT: '0' }), false);
	assert.equal(a11yAuditEnabled({ TEENVA_A11Y_AUDIT: 'off' }), false);
	assert.ok(A11Y_NOTE.length <= 450, String(A11Y_NOTE.length));
	assert.match(A11Y_NOTE, /a11y-check/);
	assert.match(A11Y_NOTE, /critical and serious/);
});

const AXE_PATH = findAxeScriptPath(fileURLToPath(import.meta.url));

test('findAxeScriptPath returns undefined for a directory with no node_modules above', () => {
	assert.equal(findAxeScriptPath('/proc/self/fdinfo'), undefined);
});

test('real headless run finds image-alt (skipped without Chromium, Playwright or axe-core)', async t => {
	let chromium: { launch(o: { headless: boolean }): Promise<{ newPage(): Promise<any>; close(): Promise<void> }> } | undefined;
	try {
		chromium = ((await import('playwright')) as any).chromium;
	} catch {
		// not installed
	}
	if (!chromium || !AXE_PATH || !existsSync(AXE_PATH)) {
		t.skip('playwright or axe-core not available');
		return;
	}
	let browser;
	try {
		browser = await chromium.launch({ headless: true });
	} catch {
		t.skip('chromium not available');
		return;
	}
	try {
		const page = await browser.newPage();
		await page.setContent('<!doctype html><html lang="en"><head><title>t</title></head><body><main><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></main></body></html>');
		const snippet = buildAxeRunSnippet({ axePath: AXE_PATH });
		const run = new Function(`return (${snippet});`)() as (p: unknown) => Promise<string>;
		const text = formatAxeResults(await run(page));
		assert.match(text, /\[critical\] image-alt/);
		assert.match(text, /img/);
	} finally {
		await browser.close();
	}
});

test('runA11yAudit opens the page, audits, and honours the off switch and open failures', async () => {
	const seen: string[] = [];
	const session = {
		run: async (r: { url: string }) => { seen.push(`open ${r.url}`); return { output: `Opened ${r.url}` }; },
		a11yAudit: async () => { seen.push('audit'); return { available: true, output: 'a11y audit: ok' }; },
	};
	const ok = await runA11yAudit(session, 'http://localhost:3000', { env: {} });
	assert.equal(ok.output, 'a11y audit: ok');
	assert.deepEqual(seen, ['open http://localhost:3000', 'audit']);
	const off = await runA11yAudit(session, 'http://x', { env: { TEENVA_A11Y_AUDIT: '0' } });
	assert.equal(off.available, false);
	assert.equal(seen.length, 2);
	const broken = await runA11yAudit({ ...session, run: async () => ({ output: 'browser failed: url must be http or https' }) }, 'ftp://x', { env: {} });
	assert.match(broken.output, /a11y audit failed: browser failed/);
});
