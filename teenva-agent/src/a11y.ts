import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Accessibility checks with axe-core (5.5.F2). Pure helpers: no editor imports.
 * The agent runs the snippet in a headless page after UI edits and reads the short summary.
 * Switch: TEENVA_A11Y_AUDIT=0 turns the prompt rule and the audit helper off.
 */

export const AXE_DEFAULT_TAGS: readonly string[] = ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'];
const ALLOWED_TAGS = new Set(['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice', 'section508', 'ACT']);

/** Last resort only. The default is a local axe-core file. A CDN needs network and an explicit opt-in. */
export const AXE_CDN_URL = 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js';

export const MAX_FORMATTED_CHARS = 2500;
const MAX_SELECTORS = 3;
const MAX_SELECTOR_CHARS = 140;
const MAX_HELP_CHARS = 160;
const IMPACT_ORDER = ['critical', 'serious', 'moderate', 'minor'] as const;

export function a11yAuditEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const value = (env.TEENVA_A11Y_AUDIT ?? '').trim().toLowerCase();
	return value !== '0' && value !== 'false' && value !== 'off';
}

/** Keep known axe tags only. Falls back to the defaults when nothing valid is left. */
export function normalizeAxeTags(tags?: readonly string[]): string[] {
	const picked = (tags ?? []).map(tag => tag.trim()).filter(tag => ALLOWED_TAGS.has(tag));
	return picked.length ? [...new Set(picked)] : [...AXE_DEFAULT_TAGS];
}

/**
 * Runs in the page. Needs `window.axe` to be loaded. Returns a compact JSON-safe result:
 * { url, violations: [{ id, impact, help, nodes: [{ target, html }] }], passes, incomplete }.
 * Used with page.evaluate(`(${AXE_PAGE_RUNNER})(${JSON.stringify(tags)})`).
 */
export const AXE_PAGE_RUNNER = `async (tags) => {
	if (!window.axe) { return { error: 'axe-core is not loaded' }; }
	const raw = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'] });
	const trim = (items) => items.map((rule) => ({
		id: rule.id,
		impact: rule.impact || 'minor',
		help: rule.help,
		nodes: rule.nodes.slice(0, 5).map((node) => ({ target: node.target, html: String(node.html || '').slice(0, 160) })),
		nodeCount: rule.nodes.length,
	}));
	return { url: location.href, violations: trim(raw.violations), incomplete: raw.incomplete.length, passes: raw.passes ? raw.passes.length : 0 };
}`;

export interface AxeSnippetOptions {
	tags?: readonly string[];
	/** Absolute path of a local axe.min.js (preferred). */
	axePath?: string;
	/** Allow loading axe-core from the CDN when no local file is given. Needs network. */
	allowCdn?: boolean;
}

/**
 * Self-contained `async (page) => { ... }` for a Playwright page. In the editor, wrap it as
 * `return (<snippet>)(page);`, because run_playwright_code already puts the code inside a function. It loads axe-core into the
 * open page (local file first, CDN only when `allowCdn`), runs it, and returns the compact JSON as a string.
 */
export function buildAxeRunSnippet(options: AxeSnippetOptions = {}): string {
	const tags = JSON.stringify(normalizeAxeTags(options.tags));
	const loadCdn = options.allowCdn
		? `await page.addScriptTag({ url: ${JSON.stringify(AXE_CDN_URL)} });`
		: `throw new Error('axe-core is not available: pass a local axe.min.js path or enable the CDN fallback');`;
	const load = options.axePath
		? `try { await page.addScriptTag({ path: ${JSON.stringify(options.axePath)} }); } catch (localError) {
			${loadCdn}
		}`
		: loadCdn;
	return `async (page) => {
	const hasAxe = await page.evaluate(() => Boolean(window.axe));
	if (!hasAxe) {
		${load}
	}
	const result = await page.evaluate(${AXE_PAGE_RUNNER}, ${tags});
	return JSON.stringify(result);
}`;
}

/**
 * Ready-made snippet for an already open page. See {@link buildAxeRunSnippet} for the wrapper the editor needs.
 * It tries the CDN because the agent cannot know a local path. Offline it fails with a clear error.
 */
export const AXE_RUN_SNIPPET: string = buildAxeRunSnippet({ allowCdn: true });

/** Find a local axe.min.js: node_modules/axe-core and pnpm's .pnpm/axe-core@* layouts, walking up from `start`. */
export function findAxeScriptPath(start: string): string | undefined {
	let dir = start;
	for (let depth = 0; depth < 12; depth++) {
		const direct = join(dir, 'node_modules', 'axe-core', 'axe.min.js');
		if (existsSync(direct)) {
			return direct;
		}
		const pnpm = join(dir, 'node_modules', '.pnpm');
		if (existsSync(pnpm)) {
			try {
				const names = readdirSync(pnpm).filter(name => name.startsWith('axe-core@')).sort().reverse();
				for (const name of names) {
					const candidate = join(pnpm, name, 'node_modules', 'axe-core', 'axe.min.js');
					if (existsSync(candidate)) {
						return candidate;
					}
				}
			} catch {
				// unreadable store: keep walking up
			}
		}
		const parent = join(dir, '..');
		if (parent === dir) {
			break;
		}
		dir = parent;
	}
	return undefined;
}

export interface AxeNode {
	target?: unknown;
	html?: string;
}

export interface AxeViolation {
	id: string;
	impact: string;
	help: string;
	nodeCount: number;
	selectors: string[];
	html?: string;
}

export interface AxeSummary {
	violations: AxeViolation[];
	total: number;
	byImpact: Record<string, number>;
	blocking: number;
	incomplete: number;
}

function parseRaw(raw: unknown): Record<string, unknown> | undefined {
	if (typeof raw === 'string') {
		try {
			const parsed: unknown = JSON.parse(raw);
			return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
		} catch {
			return undefined;
		}
	}
	return raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined;
}

function selectorOf(node: AxeNode): string {
	const target = node.target;
	const text = Array.isArray(target) ? target.map(part => Array.isArray(part) ? part.join(' ') : String(part)).join(' ') : String(target ?? '');
	return text.length > MAX_SELECTOR_CHARS ? `${text.slice(0, MAX_SELECTOR_CHARS - 1)}…` : text;
}

/** Normalize full axe results or the compact page result into a sorted summary. Never throws. */
export function summarizeAxeViolations(raw: unknown): AxeSummary {
	const parsed = parseRaw(raw);
	const list = Array.isArray(parsed?.violations) ? parsed.violations as Record<string, unknown>[] : [];
	const violations: AxeViolation[] = [];
	for (const rule of list) {
		if (!rule || typeof rule.id !== 'string') {
			continue;
		}
		const nodes = Array.isArray(rule.nodes) ? rule.nodes as AxeNode[] : [];
		const impact = typeof rule.impact === 'string' && rule.impact ? rule.impact : 'minor';
		violations.push({
			id: rule.id,
			impact,
			help: String(rule.help ?? '').slice(0, MAX_HELP_CHARS),
			nodeCount: typeof rule.nodeCount === 'number' ? rule.nodeCount : nodes.length,
			selectors: nodes.slice(0, MAX_SELECTORS).map(selectorOf).filter(Boolean),
			html: nodes[0]?.html ? String(nodes[0].html).slice(0, 100) : undefined,
		});
	}
	const rank = (impact: string): number => {
		const index = (IMPACT_ORDER as readonly string[]).indexOf(impact);
		return index === -1 ? IMPACT_ORDER.length : index;
	};
	violations.sort((a, b) => rank(a.impact) - rank(b.impact) || b.nodeCount - a.nodeCount || a.id.localeCompare(b.id));
	const byImpact: Record<string, number> = {};
	for (const violation of violations) {
		byImpact[violation.impact] = (byImpact[violation.impact] ?? 0) + 1;
	}
	const incomplete = Array.isArray(parsed?.incomplete) ? parsed.incomplete.length : typeof parsed?.incomplete === 'number' ? parsed.incomplete : 0;
	return {
		violations,
		total: violations.length,
		byImpact,
		blocking: (byImpact.critical ?? 0) + (byImpact.serious ?? 0),
		incomplete,
	};
}

/** Short, prioritised text for the model. Capped at about 2500 characters. */
export function formatAxeResults(raw: unknown, maxChars: number = MAX_FORMATTED_CHARS): string {
	const parsed = parseRaw(raw);
	if (!parsed) {
		return 'a11y audit: no readable axe result.';
	}
	if (typeof parsed.error === 'string') {
		return `a11y audit failed: ${parsed.error}`;
	}
	const summary = summarizeAxeViolations(parsed);
	if (summary.total === 0) {
		return `a11y audit: no axe violations${summary.incomplete ? ` (${summary.incomplete} checks need manual review)` : ''}.`;
	}
	const counts = IMPACT_ORDER.filter(impact => summary.byImpact[impact]).map(impact => `${summary.byImpact[impact]} ${impact}`);
	const head = `a11y audit: ${summary.total} violation${summary.total === 1 ? '' : 's'} (${counts.join(', ')}). Fix critical and serious first.`;
	const lines: string[] = [head];
	let used = head.length;
	let shown = 0;
	for (const violation of summary.violations) {
		const block = [`- [${violation.impact}] ${violation.id}: ${violation.help} (${violation.nodeCount} element${violation.nodeCount === 1 ? '' : 's'})`]
			.concat(violation.selectors.map(selector => `    ${selector}`))
			.join('\n');
		const reserve = 40;
		if (used + block.length + 1 > maxChars - reserve) {
			break;
		}
		lines.push(block);
		used += block.length + 1;
		shown++;
	}
	if (shown < summary.total) {
		lines.push(`... ${summary.total - shown} more violation${summary.total - shown === 1 ? '' : 's'} not shown.`);
	}
	return lines.join('\n').slice(0, maxChars);
}

export interface A11ySessionLike {
	run(request: { action: 'open'; url: string }): Promise<{ output: string }>;
	a11yAudit(options?: { tags?: string[]; allowCdn?: boolean }): Promise<{ available: boolean; output: string; summary?: AxeSummary }>;
}

/** Harness helper: open `url` in a headless session and return the axe summary. Off with TEENVA_A11Y_AUDIT=0. */
export async function runA11yAudit(
	session: A11ySessionLike,
	url: string,
	options: { tags?: string[]; allowCdn?: boolean; env?: Record<string, string | undefined> } = {},
): Promise<{ available: boolean; output: string; summary?: AxeSummary }> {
	if (!a11yAuditEnabled(options.env)) {
		return { available: false, output: 'a11y audit is turned off (TEENVA_A11Y_AUDIT=0).' };
	}
	const opened = await session.run({ action: 'open', url });
	if (opened.output.startsWith('browser failed')) {
		return { available: false, output: `a11y audit failed: ${opened.output}` };
	}
	return session.a11yAudit({ tags: options.tags, allowCdn: options.allowCdn });
}
