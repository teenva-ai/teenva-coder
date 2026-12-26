import { a11yAuditEnabled } from './a11y.ts';
import { A11Y_NOTE } from './ui-guidance-a11y.ts';

/**
 * Static UI guidance text (checklist 5.3.F1). The parent wires it into the working-style block, only for
 * workspaces that have UI files. Kept constant so the prompt prefix stays identical between rounds.
 */

/** Working-style note: UI edits reuse the project's tokens and classes. Roughly 400 characters. */
export const UI_TOKEN_NOTE = 'UI edits: use the existing design tokens, CSS variables, theme values and utility classes instead of raw hex colors or px values. Look up the token or class first (the Design system block, find_components, search). Keep spacing and font sizes on the existing scale. When no token fits, say so and add one to the token file rather than hardcoding a literal. Run ui_lint on changed UI files when it is available.';

/** After a layout change: run the responsive-check skill (5.4.F2, 5.7.F2). Static for prompt cache. */
export const UI_SCREENSHOT_NOTE = 'After a UI change that affects layout, load the responsive-check skill and check the page at 375, 768 and 1280 px. Skip this for a colour, text or other small change. Use the visual-critique skill only when the user gave a design or asked for a visual review.';

const UI_FILE_HINT = /\.(tsx|jsx|svelte|vue|css|scss|sass|less|html)\b|Design system:/;

/** True when the repository map shows UI files or a detected design system. The map is cached, so this is stable per workspace. */
export function workspaceHasUi(repoMap: string | undefined): boolean {
	return !!repoMap && UI_FILE_HINT.test(repoMap);
}

/**
 * The "UI work" block for the working style (5.3.F1, 5.5.F2). Empty for a workspace with no UI files, so
 * non-UI projects keep the exact same prompt. Static text per workspace, so the prompt prefix stays stable.
 */
export function uiGuidanceBlock(repoMap: string | undefined, env: Record<string, string | undefined> = typeof process === 'undefined' ? {} : process.env): string {
	if (!workspaceHasUi(repoMap) || /^(0|off|false|no)$/i.test((env.TEENVA_UI_GUIDANCE ?? '').trim())) {
		return '';
	}
	const lines = [UI_TOKEN_NOTE, UI_SCREENSHOT_NOTE];
	if (a11yAuditEnabled(env)) {
		lines.push(A11Y_NOTE);
	}
	return `# UI work\n\n${lines.map(line => `- ${line}`).join('\n')}`;
}
