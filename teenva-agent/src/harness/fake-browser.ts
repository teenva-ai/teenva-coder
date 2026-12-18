import path from 'node:path';
import type { MemoryHost } from '../memory-host.ts';
import type { BrowserRequest, BrowserResult } from '../types.ts';

const TINY_PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * Injects an in-memory `host.browser` that reads fixture HTML from the harness workspace.
 * Offline scripted tasks use this instead of Playwright.
 */
export function attachFakeBrowser(host: MemoryHost): void {
	let pageText = '';
	let open = false;

	host.browser = async (request: BrowserRequest): Promise<BrowserResult> => {
		if (request.action === 'open' || request.action === 'navigate') {
			const url = request.url ?? '';
			const filePath = pathFromBrowserUrl(host.workspaceRoot, url);
			const html = host.files.get(filePath) ?? '';
			pageText = stripHtml(html);
			open = true;
			return { output: `Opened ${url}` };
		}
		if (!open) {
			return { output: 'browser failed: no page is open' };
		}
		if (request.action === 'snapshot') {
			return {
				output: pageText
					? `- document\n  - heading "${pageText}"\n  - text: ${pageText}`
					: '(empty page)',
			};
		}
		if (request.action === 'a11y_audit') {
			return {
				output: pageText
					? `a11y audit: 0 violations. Visible text: ${pageText}`
					: 'a11y audit: 0 violations. (empty page)',
			};
		}
		if (request.action === 'screenshot') {
			return {
				output: 'screenshot attached (70 bytes, image/png).',
				image: { mediaType: 'image/png', base64: TINY_PNG_BASE64 },
			};
		}
		if (request.action === 'click') {
			return { output: `Clicked ${request.selector ?? '(none)'}` };
		}
		if (request.action === 'type') {
			return { output: `Typed into ${request.selector ?? '(none)'}` };
		}
		return { output: `browser failed: unsupported action` };
	};
}

/** True when the task script or tags need a browser. */
export function taskNeedsBrowser(task: { tags?: string[]; script?: Array<{ toolCalls?: Array<{ name: string }> }> }): boolean {
	if (task.tags?.includes('browser')) {
		return true;
	}
	for (const turn of task.script ?? []) {
		for (const call of turn.toolCalls ?? []) {
			if (call.name === 'browser') {
				return true;
			}
		}
	}
	return false;
}

function pathFromBrowserUrl(root: string, url: string): string {
	if (url.startsWith('file:')) {
		try {
			return decodeURIComponent(new URL(url).pathname);
		} catch {
			return path.resolve(root, url);
		}
	}
	return path.resolve(root, url);
}

function stripHtml(html: string): string {
	return html
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}
