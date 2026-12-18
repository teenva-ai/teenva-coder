/**
 * `ui_lint` (5.3.F2): a read-only check the model can call on a file or a snippet. It extracts the workspace's design
 * tokens (cached for a minute) and reports raw colors, off-scale spacing and font sizes, arbitrary Tailwind values and
 * inline style literals, with the token to use. Switch: `TEENVA_UI_LINT=0`.
 */

import { extractDesignTokens, isDesignTokenPath, type DesignToken } from './design-tokens.ts';
import { formatTokenLint, lintTokenUsage, type TokenLintKind } from './token-lint.ts';
import { TtlCache } from './ttl-cache.ts';
import type { TeenvaHost, ToolOutcome } from './types.ts';

const TOKEN_TTL_MS = 60_000;
const MAX_TOKEN_FILES = 40;
const MAX_LINT_CHARS = 400_000;
const tokenCache = new TtlCache<DesignToken[]>(TOKEN_TTL_MS);

export function clearUiLintTokenCache(root?: string): void {
	tokenCache.clear(root);
}

function normalize(filePath: string, root: string): string {
	let value = filePath.replace(/\\/g, '/');
	const prefix = root.replace(/\\/g, '/').replace(/\/+$/, '');
	if (prefix && value.startsWith(`${prefix}/`)) {
		value = value.slice(prefix.length + 1);
	}
	return value.replace(/^\.\//, '');
}

/** Tokens of the host's workspace, from its token and theme files. */
export async function workspaceDesignTokens(host: TeenvaHost): Promise<DesignToken[]> {
	return tokenCache.get(host.workspaceRoot, async () => {
		const listed = await host.listFiles();
		const tokens: DesignToken[] = [];
		let files = 0;
		for (const file of listed) {
			const relative = normalize(file.path, host.workspaceRoot);
			if (!isDesignTokenPath(relative) || files >= MAX_TOKEN_FILES) {
				continue;
			}
			files++;
			tokens.push(...extractDesignTokens(relative, file.content));
		}
		return tokens;
	});
}

function kindFor(filePath: string, requested: unknown): TokenLintKind {
	if (requested === 'css' || requested === 'tailwind' || requested === 'jsx') {
		return requested;
	}
	return /\.(?:css|scss|sass|less|pcss|postcss)$/i.test(filePath) ? 'css' : 'jsx';
}

export async function uiLintTool(input: Record<string, unknown>, host: TeenvaHost): Promise<ToolOutcome> {
	const filePath = typeof input.path === 'string' ? input.path.trim() : '';
	let text = typeof input.text === 'string' ? input.text : '';
	if (!filePath && !text) {
		return { success: false, output: 'ui_lint needs a path or text.' };
	}
	if (filePath) {
		try {
			text = await host.readFile(filePath);
		} catch {
			return { success: false, output: `ui_lint could not read ${filePath}.` };
		}
	}
	const truncated = text.length > MAX_LINT_CHARS;
	if (truncated) {
		text = text.slice(0, MAX_LINT_CHARS);
	}
	const kind = kindFor(filePath, input.kind);
	const tokens = await workspaceDesignTokens(host);
	const issues = lintTokenUsage(text, tokens, { kind, lineComments: /\.(?:scss|sass|less)$/i.test(filePath) || kind !== 'css' });
	const label = filePath || 'text';
	const note = tokens.length === 0 ? '\nNo design tokens were found in this workspace; spacing is checked against a 4px grid.' : '';
	return { success: true, output: `${formatTokenLint(issues, label, issues.length >= 50)}${note}${truncated ? '\n(input truncated)' : ''}` };
}
