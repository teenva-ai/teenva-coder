import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearUiLintTokenCache, uiLintTool, workspaceDesignTokens } from '../src/ui-lint-tool.ts';
import { formatTokenLint, lintTokenUsage, uiLintEnabled, type LintToken } from '../src/token-lint.ts';
import { TOOL_DEFINITIONS, definitionsNamed, toolSwitchOn } from '../src/tool-definitions.ts';
import { executeTool, type ToolContext } from '../src/tools.ts';
import { classifyBuildCommand, isCheckCommand } from '../src/verification.ts';
import type { TeenvaHost } from '../src/types.ts';

const TOKENS: LintToken[] = [
	{ name: '--color-primary', value: '#3b82f6', type: 'color' },
	{ name: '--space-2', value: '0.5rem', type: 'spacing' },
	{ name: '--space-4', value: '1rem', type: 'spacing' },
	{ name: '--text-lg', value: '18px', type: 'font' },
];

describe('lintTokenUsage: css', () => {
	const css = `.a {
  color: #3b82f6;
  background: var(--x, #fff);
  padding: 16px 13px;
  --raw: #123;
  font-size: 18px;
  margin: 0 5px; /* padding: 7px */
}`;
	const issues = lintTokenUsage(css, TOKENS, { kind: 'css' });

	it('reports an equal token for raw colors, spacing and font sizes with line and column', () => {
		assert.deepEqual(issues.find(issue => issue.rule === 'raw-color'), { line: 2, column: 10, rule: 'raw-color', found: '#3b82f6', suggestion: 'use var(--color-primary)' });
		assert.deepEqual(issues.find(issue => issue.found === 'padding: 16px'), { line: 4, column: 12, rule: 'raw-spacing', found: 'padding: 16px', suggestion: 'use var(--space-4)' });
		assert.deepEqual(issues.find(issue => issue.rule === 'raw-font-size'), { line: 6, column: 14, rule: 'raw-font-size', found: 'font-size: 18px', suggestion: 'use var(--text-lg)' });
	});

	it('flags values off the token scale with the nearest token', () => {
		const off = issues.find(issue => issue.found === 'padding: 13px');
		assert.equal(off?.rule, 'off-scale');
		assert.match(off?.suggestion ?? '', /nearest is --space-4/);
		assert.equal(issues.find(issue => issue.found === 'margin: 5px')?.rule, 'off-scale');
	});

	it('ignores var() fallbacks, custom property definitions, comments and zero', () => {
		assert.equal(issues.some(issue => issue.found === '#fff' || issue.found === '#123' || issue.found.includes('7px') || issue.found.includes('0')), false);
	});

	it('reports a near color with the token and the distance note', () => {
		const near = lintTokenUsage('.a { color: #3b82f7; }', TOKENS, { kind: 'css' });
		assert.equal(near.length, 1);
		assert.match(near[0].suggestion, /var\(--color-primary\).*near #3b82f7/);
		assert.match(lintTokenUsage('.a { color: #ff0000; }', TOKENS, { kind: 'css' })[0].suggestion, /no token matches/);
	});

	it('uses a 4px grid and a default type scale when there are no tokens', () => {
		const none = lintTokenUsage('.a{padding:6px;margin:8px;font-size:15px;gap:2px;font-size:17px;color:rgb(1,2,3)}', [], { kind: 'css' });
		assert.deepEqual(none.map(issue => issue.found), ['padding: 6px', 'font-size: 17px', 'rgb(1,2,3)']);
		assert.match(none[0].suggestion, /off the 4px grid; nearest is 8px/);
	});

	it('understands a single spacing unit token (Tailwind v4 --spacing)', () => {
		const unit: LintToken[] = [{ name: '--spacing', value: '0.25rem', type: 'spacing' }];
		assert.equal(lintTokenUsage('.a{padding:12px}', unit, { kind: 'css' })[0].suggestion, 'use calc(var(--spacing) * 3)');
		assert.equal(lintTokenUsage('.a{padding:13px}', unit, { kind: 'css' })[0].rule, 'off-scale');
	});

	it('caps the findings', () => {
		const many = Array.from({ length: 100 }, (_, index) => `.c${index}{color:#${String(100 + index)}}`).join('\n');
		assert.equal(lintTokenUsage(many, [], { kind: 'css' }).length, 50);
		assert.equal(lintTokenUsage(many, [], { kind: 'css', max: 7 }).length, 7);
	});

	it('skips // comments only when asked (scss)', () => {
		assert.equal(lintTokenUsage('// color: #fff\n.a{color:red}', [], { kind: 'css', lineComments: true }).length, 0);
	});
});

describe('lintTokenUsage: tailwind and jsx', () => {
	it('flags arbitrary Tailwind values with a scale class or token', () => {
		const issues = lintTokenUsage('<div className="p-[13px] bg-[#3b82f7] text-[17px] m-[16px] hover:p-[32px] w-[300px] top-[-8px]">', TOKENS, { kind: 'tailwind' });
		assert.deepEqual(issues.map(issue => [issue.rule, issue.found]), [
			['off-scale', 'p-[13px]'],
			['arbitrary-value', 'bg-[#3b82f7]'],
			['off-scale', 'text-[17px]'],
			['arbitrary-value', 'm-[16px]'],
			['off-scale', 'hover:p-[32px]'],
			['arbitrary-value', 'top-[-8px]'],
		]);
		assert.match(issues[1].suggestion, /theme color --color-primary/);
		assert.equal(issues[3].suggestion, 'use var(--space-4)');
	});

	it('suggests a scale class on the default grid and ignores non-spacing arbitrary values', () => {
		const issues = lintTokenUsage('<div class="p-[16px] bg-[url(/a.png)] grid-cols-[1fr_2fr] w-[50%]">', [], { kind: 'tailwind' });
		assert.deepEqual(issues.map(issue => [issue.found, issue.suggestion]), [['p-[16px]', 'use the scale class p-4']]);
	});

	it('flags inline style literals in JSX with the token', () => {
		const issues = lintTokenUsage("<div style={{ padding: 13, color: '#3b82f6', marginTop: '16px', zIndex: 3 }} />", TOKENS, { kind: 'jsx' });
		assert.deepEqual(issues.map(issue => [issue.rule, issue.found]), [['inline-style', 'padding: 13px'], ['inline-style', '#3b82f6'], ['inline-style', 'margin-top: 16px']]);
		assert.equal(issues[1].suggestion, 'use var(--color-primary)');
		assert.deepEqual(lintTokenUsage('<div style="color:#3b82f6">', TOKENS, { kind: 'jsx' }).map(issue => issue.rule), ['inline-style']);
	});

	it('formats a clean file and a list', () => {
		assert.equal(formatTokenLint([], 'a.css'), 'ui_lint: no violations in a.css.');
		const text = formatTokenLint(lintTokenUsage('.a{color:#3b82f6}', TOKENS, { kind: 'css' }), 'a.css');
		assert.match(text, /^ui_lint: 1 violation in a\.css\.\na\.css:1:10 raw-color #3b82f6 -> use var\(--color-primary\)/);
	});
});

function host(files: Record<string, string>): TeenvaHost {
	return {
		workspaceRoot: '/ws',
		readFile: async (file: string) => {
			const key = file.replace(/^\/ws\//, '');
			if (!(key in files)) {
				throw new Error('missing');
			}
			return files[key];
		},
		listFiles: async () => Object.entries(files).map(([file, content]) => ({ path: `/ws/${file}`, content })),
	} as unknown as TeenvaHost;
}

describe('ui_lint tool', () => {
	const files = {
		'src/styles/tokens.css': ':root { --color-primary: #3b82f6; --space-4: 1rem; }',
		'src/Button.css': '.btn { color: #3b82f6; padding: 15px; }',
		'src/Clean.css': '.btn { color: var(--color-primary); padding: var(--space-4); }',
		'src/Card.tsx': 'export const Card = () => <div className="p-[15px]" />;',
	};

	it('lints a workspace file against the workspace tokens', async () => {
		clearUiLintTokenCache();
		const outcome = await uiLintTool({ path: 'src/Button.css' }, host(files));
		assert.equal(outcome.success, true);
		assert.match(outcome.output, /^ui_lint: 2 violations in src\/Button\.css\./);
		assert.match(outcome.output, /src\/Button\.css:1:15 raw-color #3b82f6 -> use var\(--color-primary\)/);
		assert.match(outcome.output, /off-scale padding: 15px/);
	});

	it('reports a clean file, lints text and tsx, and handles bad input', async () => {
		clearUiLintTokenCache();
		assert.equal((await uiLintTool({ path: 'src/Clean.css' }, host(files))).output, 'ui_lint: no violations in src/Clean.css.');
		assert.match((await uiLintTool({ text: '.a{color:#3b82f6}', kind: 'css' }, host(files))).output, /raw-color/);
		assert.match((await uiLintTool({ path: 'src/Card.tsx' }, host(files))).output, /off-scale p-\[15px\]/);
		assert.equal((await uiLintTool({}, host(files))).success, false);
		assert.equal((await uiLintTool({ path: 'nope.css' }, host(files))).success, false);
	});

	it('says when the workspace has no tokens', async () => {
		clearUiLintTokenCache();
		const outcome = await uiLintTool({ text: '.a{padding:6px}', kind: 'css' }, host({ 'a.ts': 'x' }));
		assert.match(outcome.output, /No design tokens were found/);
		assert.match(outcome.output, /off-scale/);
		assert.deepEqual(await workspaceDesignTokens(host({ 'a.ts': 'x' })), []);
	});

	it('is a switchable tool reachable through executeTool', async () => {
		clearUiLintTokenCache();
		assert.ok(TOOL_DEFINITIONS.some(tool => tool.name === 'ui_lint' && /^Read-only\./.test(tool.description)));
		assert.equal(toolSwitchOn('ui_lint', {}), true);
		assert.equal(toolSwitchOn('ui_lint', { TEENVA_UI_LINT: '0' }), false);
		assert.equal(uiLintEnabled({ TEENVA_UI_LINT: 'off' }), false);
		assert.equal(definitionsNamed(['ui_lint']).length, process.env.TEENVA_UI_LINT === '0' ? 0 : 1);
		const outcome = await executeTool('ui_lint', { text: '.a{color:#3b82f6}', kind: 'css' }, { host: host(files), mcpToolNames: new Set<string>() } as unknown as ToolContext);
		assert.equal(outcome.success, true);
		assert.match(outcome.output, /raw-color/);
	});
});

describe('stylelint as a verification command', () => {
	it('recognises stylelint and prettier --check as checks', () => {
		for (const command of ['npx stylelint "src/**/*.css"', 'stylelint src', 'pnpm exec stylelint src/a.scss', 'npm run lint:css', 'npm run lint:styles', 'yarn lint:css', 'npx prettier --check src', 'prettier -c --check .']) {
			assert.equal(isCheckCommand(command), true, command);
		}
		assert.equal(isCheckCommand('npx prettier --write src'), false);
	});

	it('does not count stylelint as a build or a type check', () => {
		assert.equal(classifyBuildCommand('npx stylelint src'), undefined);
	});
});
