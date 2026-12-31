/**
 * Headless Playwright session for the standalone runtime and the editor (5.8.F3).
 * Optional dynamic import: a missing playwright package yields a clear error, never a crash.
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { AXE_CDN_URL, AXE_PAGE_RUNNER, findAxeScriptPath, formatAxeResults, normalizeAxeTags, summarizeAxeViolations, type AxeSummary } from './a11y.ts';
import type { BrowserRequest, BrowserResult } from './types.ts';

const MAX_IMAGE_BYTES = 1_500_000;

interface PlaywrightPage {
	goto(url: string, options: { waitUntil: 'domcontentloaded'; timeout: number }): Promise<unknown>;
	click(selector: string, options: { timeout: number }): Promise<void>;
	fill(selector: string, text: string, options: { timeout: number }): Promise<void>;
	screenshot(options: { type: 'png' }): Promise<Buffer>;
	locator(selector: string): { ariaSnapshot(): Promise<string> };
	evaluate<T>(pageFunction: string | (() => T)): Promise<T>;
	setViewportSize?(size: { width: number; height: number }): Promise<void>;
}

export interface A11yAuditOptions {
	/** axe rule tags. Defaults to wcag2a, wcag2aa, wcag21aa, best-practice. */
	tags?: string[];
	/** Load axe-core from the CDN when no local copy exists. Off by default so the audit works offline. */
	allowCdn?: boolean;
	/** Path of a local axe.min.js. Defaults to the one found in node_modules. */
	axePath?: string;
}

export interface A11yAuditResult {
	available: boolean;
	/** Short prioritised text for the model. */
	output: string;
	summary?: AxeSummary;
}

interface PlaywrightBrowser {
	newPage(): Promise<PlaywrightPage>;
	close(): Promise<void>;
}

/**
 * A checkout has `playwright`, which re-exports its own `playwright-core`. The packaged editor ships
 * only that `playwright-core`. The order matters in a checkout, where the nearest `playwright-core`
 * can be another version that expects another Chromium.
 */
function loadPlaywright(): Promise<unknown> {
	return import('playwright').catch(() => import('playwright-core'));
}

/** One headless page. It never moves the OS pointer. */
export class BrowserSession {
	private browser: PlaywrightBrowser | undefined;
	private page: PlaywrightPage | undefined;

	/** `loader` lets tests replace the Playwright import. */
	private readonly loader: () => Promise<unknown>;
	constructor(loader?: () => Promise<unknown>) {
		this.loader = loader ?? loadPlaywright;
	}

	/** Screenshot at a given viewport size (5.4.F3). */
	async screenshot(viewport?: { width: number; height: number }): Promise<BrowserResult> {
		if (viewport && this.page?.setViewportSize) {
			await this.page.setViewportSize(viewport);
		}
		return this.run({ action: 'screenshot' });
	}

	/** Runs axe-core on the open page. Never throws: a missing axe-core gives a clear unavailable result. */
	async a11yAudit(options: A11yAuditOptions = {}): Promise<A11yAuditResult> {
		const page = this.page;
		if (!page) {
			return { available: false, output: 'a11y audit failed: no page is open' };
		}
		try {
			const loaded = await page.evaluate<boolean>('Boolean(window.axe)');
			if (!loaded) {
				const source = await this.readAxeSource(options);
				if (!source) {
					return { available: false, output: 'a11y audit: axe-core not available (no local axe-core found and the CDN fallback is off).' };
				}
				await page.evaluate<unknown>(source);
			}
			const tags = JSON.stringify(normalizeAxeTags(options.tags));
			const raw = await page.evaluate<unknown>(`(${AXE_PAGE_RUNNER})(${tags})`);
			return { available: true, output: formatAxeResults(raw), summary: summarizeAxeViolations(raw) };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { available: false, output: `a11y audit failed: ${message}` };
		}
	}

	private async readAxeSource(options: A11yAuditOptions): Promise<string | undefined> {
		const axePath = options.axePath ?? findAxeScriptPath(typeof __dirname === 'string' ? __dirname : process.cwd());
		if (axePath) {
			try {
				return await readFile(axePath, 'utf8');
			} catch {
				// fall through to the CDN option
			}
		}
		if (options.allowCdn) {
			const response = await fetch(AXE_CDN_URL);
			if (response.ok) {
				return await response.text();
			}
		}
		return undefined;
	}

	async run(request: BrowserRequest): Promise<BrowserResult> {
		try {
			if (request.action === 'a11y_audit') {
				const result = await this.a11yAudit({ tags: request.tags });
				return { output: result.output };
			}
			if (request.action === 'open' || request.action === 'navigate') {
				if (!isAllowedUrl(request.url)) {
					return { output: 'browser failed: url must be http(s) or a file:// URL' };
				}
				const page = await this.ensurePage();
				await page.goto(request.url!, { waitUntil: 'domcontentloaded', timeout: 30_000 });
				return { output: `Opened ${request.url}` };
			}
			if (!this.page) {
				return { output: 'browser failed: no page is open' };
			}
			if (request.action === 'snapshot') {
				return { output: await snapshot(this.page) };
			}
			if (request.action === 'click') {
				if (!request.selector) {
					return { output: 'browser failed: click requires a selector' };
				}
				await this.page.click(request.selector, { timeout: 10_000 });
				return { output: `Clicked ${request.selector}` };
			}
			if (request.action === 'type') {
				if (!request.selector || request.text === undefined) {
					return { output: 'browser failed: type requires a selector and text' };
				}
				await this.page.fill(request.selector, request.text, { timeout: 10_000 });
				return { output: `Typed into ${request.selector}` };
			}
			if (request.viewport && this.page.setViewportSize) {
				await this.page.setViewportSize(request.viewport);
			}
			const bytes = await this.page.screenshot({ type: 'png' });
			if (bytes.byteLength > MAX_IMAGE_BYTES) {
				return { output: 'browser failed: screenshot is larger than 1.5 MB' };
			}
			return {
				output: `screenshot attached (${bytes.byteLength} bytes, image/png).`,
				image: { mediaType: 'image/png', base64: Buffer.from(bytes).toString('base64') },
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { output: `browser failed: ${message}` };
		}
	}

	async close(): Promise<void> {
		await this.browser?.close().catch(() => undefined);
		this.browser = undefined;
		this.page = undefined;
	}

	private async ensurePage(): Promise<PlaywrightPage> {
		if (this.page) {
			return this.page;
		}
		let playwright: { chromium: { launch(options: { headless: boolean }): Promise<PlaywrightBrowser> } };
		try {
			playwright = await this.loader() as typeof playwright;
		} catch {
			throw new Error('Playwright is not installed. Run: npx playwright install chromium');
		}
		this.browser = await playwright.chromium.launch({ headless: true });
		this.page = await this.browser.newPage();
		return this.page;
	}
}

/** True for http(s) and file:// URLs (workspace checks happen in the tool). */
export function isAllowedUrl(value: string | undefined): value is string {
	if (!value) {
		return false;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:';
	} catch {
		return false;
	}
}

/**
 * Resolve a browser URL: http(s) pass through; a workspace-relative path or file:// must stay inside `root`.
 */
export function resolveBrowserUrl(root: string, value: string | undefined): string | { error: string } {
	if (!value || !value.trim()) {
		return { error: 'browser needs a url' };
	}
	const trimmed = value.trim();
	try {
		const url = new URL(trimmed);
		if (url.protocol === 'http:' || url.protocol === 'https:') {
			return trimmed;
		}
		if (url.protocol === 'file:') {
			const filePath = decodeURIComponent(url.pathname);
			const relative = path.relative(root, filePath);
			if (relative.startsWith('..') || path.isAbsolute(relative)) {
				return { error: 'file:// url is outside the workspace' };
			}
			return trimmed;
		}
		return { error: 'url must be http(s) or file:// within the workspace' };
	} catch {
		const resolved = path.resolve(root, trimmed);
		const relative = path.relative(root, resolved);
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			return { error: 'path is outside the workspace' };
		}
		return pathToFileURL(resolved).href;
	}
}

export function browserToolEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_BROWSER ?? '').trim());
}

async function snapshot(page: PlaywrightPage): Promise<string> {
	try {
		const tree = await page.locator('body').ariaSnapshot();
		if (tree.trim()) {
			return tree;
		}
	} catch {
		// Older Playwright builds have no ariaSnapshot. The text fallback is still a page read.
	}
	const text = await page.evaluate<string>('document.body ? document.body.innerText : ""');
	return text.trim() || '(empty page)';
}
