import type { BrowserRequest, BrowserResult } from '../../../../../teenva-agent/src/types.ts';

const MAX_IMAGE_BYTES = 1_500_000;

interface PlaywrightPage {
	goto(url: string, options: { waitUntil: 'domcontentloaded'; timeout: number }): Promise<unknown>;
	click(selector: string, options: { timeout: number }): Promise<void>;
	fill(selector: string, text: string, options: { timeout: number }): Promise<void>;
	screenshot(options: { type: 'png' }): Promise<Buffer>;
	locator(selector: string): { ariaSnapshot(): Promise<string> };
	evaluate<T>(pageFunction: string | (() => T)): Promise<T>;
}

interface PlaywrightBrowser {
	newPage(): Promise<PlaywrightPage>;
	close(): Promise<void>;
}

/** One headless page in the extension host. It never moves the OS pointer. */
export class BrowserSession {
	private browser: PlaywrightBrowser | undefined;
	private page: PlaywrightPage | undefined;

	async run(request: BrowserRequest): Promise<BrowserResult> {
		try {
			if (request.action === 'open' || request.action === 'navigate') {
				if (!isHttpUrl(request.url)) {
					return { output: 'browser failed: url must be http or https' };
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
			playwright = await import('playwright') as typeof playwright;
		} catch {
			throw new Error('Playwright is not installed in the extension host');
		}
		this.browser = await playwright.chromium.launch({ headless: true });
		this.page = await this.browser.newPage();
		return this.page;
	}
}

function isHttpUrl(value: string | undefined): value is string {
	if (!value) {
		return false;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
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
