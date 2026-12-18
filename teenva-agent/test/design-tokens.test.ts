import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractFile } from '../src/code-index/extract.ts';
import {
	DESIGN_BLOCK_CAP,
	buildDesignSystemBlock,
	classifyTokenType,
	designSystemEnabled,
	detectDesignSystem,
	extractDesignTokens,
	formatDesignSystemBlock,
	isDesignTokenPath,
	parseColor,
	tokenSymbols,
	MAX_TOKENS_PER_FILE,
} from '../src/design-tokens.ts';
import { compactRepoMap } from '../src/prompt-trim.ts';
import { buildRepoMap } from '../src/context.ts';
import { UI_TOKEN_NOTE } from '../src/ui-guidance.ts';

const byName = (tokens: ReturnType<typeof extractDesignTokens>, name: string) => tokens.find(token => token.name === name);

describe('extractDesignTokens: CSS', () => {
	const css = `/* --commented: #000; */
:root {
  --background: 0 0% 100%;
  --primary: oklch(0.5 0.2 200);
  --radius: 0.5rem;
  --tw-ring: 1px;
}
.dark { --background: 222 47% 11%; }
.card { --local: 4px; padding: 4px; }
@theme {
  --color-brand-500: #ff0000;
  --spacing: 0.25rem;
  --font-sans: Inter, sans-serif;
  --shadow-md: 0 1px 2px rgb(0 0 0 / 0.1);
  --breakpoint-md: 48rem;
}
[data-theme="dim"] { --color-bg: #111; }`;
	const tokens = extractDesignTokens('src/app/globals.css', css);

	it('reads :root, .dark, [data-theme] and @theme custom properties with line numbers and types', () => {
		assert.deepEqual(byName(tokens, '--background'), { name: '--background', value: '0 0% 100%', type: 'color', line: 3 });
		assert.equal(byName(tokens, '--primary')?.type, 'color');
		assert.equal(byName(tokens, '--radius')?.type, 'radius');
		assert.equal(byName(tokens, '--color-brand-500')?.line, 11);
		assert.equal(byName(tokens, '--spacing')?.type, 'spacing');
		assert.equal(byName(tokens, '--font-sans')?.type, 'font');
		assert.equal(byName(tokens, '--shadow-md')?.type, 'shadow');
		assert.equal(byName(tokens, '--breakpoint-md')?.type, 'breakpoint');
		assert.equal(byName(tokens, '--color-bg')?.value, '#111');
		assert.equal(tokens.filter(token => token.name === '--background').length, 2);
	});

	it('skips comments, --tw- internals and properties declared on component selectors', () => {
		assert.equal(byName(tokens, '--commented'), undefined);
		assert.equal(byName(tokens, '--tw-ring'), undefined);
		assert.equal(byName(tokens, '--local'), undefined);
	});

	it('reads SCSS and Less variables at the top level only', () => {
		const scss = extractDesignTokens('styles/_variables.scss', '$space-4: 1rem !default;\n$primary: #fff; // c\n.a { $local: 1px; }\n');
		assert.deepEqual(scss.map(token => [token.name, token.value, token.type, token.line]), [['$space-4', '1rem', 'spacing', 1], ['$primary', '#fff', 'color', 2]]);
		const less = extractDesignTokens('theme.less', '@brand: #123456;\n.a { @x: 1px; }');
		assert.deepEqual(less.map(token => token.name), ['@brand']);
	});
});

describe('extractDesignTokens: Tailwind config', () => {
	const config = `import type { Config } from 'tailwindcss';
export default {
  content: ['./src/**/*.tsx'],
  theme: {
    screens: { sm: '640px' },
    extend: {
      colors: { primary: { 500: '#3b82f6', DEFAULT: '#2563eb' }, fg: 'var(--fg)', computed: fn('x'), ...spread },
      spacing: { '4.5': '1.125rem' },
      fontFamily: { sans: ['Inter', 'sans-serif'] },
      fontSize: { sm: ['0.875rem', { lineHeight: '1.25rem' }] },
      borderRadius: { xl: '1rem' },
      keyframes: { spin: { to: { transform: 'rotate(1turn)' } } },
    },
  },
} satisfies Config;`;
	const tokens = extractDesignTokens('tailwind.config.ts', config);

	it('flattens theme and theme.extend keys with dotted names and types', () => {
		assert.equal(byName(tokens, 'screens.sm')?.type, 'breakpoint');
		assert.equal(byName(tokens, 'colors.primary.500')?.value, '#3b82f6');
		assert.equal(byName(tokens, 'colors.primary.500')?.line, 7);
		assert.equal(byName(tokens, 'colors.primary')?.value, '#2563eb');
		assert.equal(byName(tokens, 'spacing.4.5')?.type, 'spacing');
		assert.equal(byName(tokens, 'fontFamily.sans')?.value, 'Inter, sans-serif');
		assert.equal(byName(tokens, 'fontSize.sm')?.value, '0.875rem');
		assert.equal(byName(tokens, 'borderRadius.xl')?.type, 'radius');
	});

	it('keeps only literal values and known theme sections', () => {
		assert.equal(byName(tokens, 'colors.computed'), undefined);
		assert.equal(tokens.some(token => token.name.startsWith('keyframes')), false);
	});
});

describe('extractDesignTokens: JSON and theme objects', () => {
	it('reads W3C $value tokens with inherited $type and Style Dictionary value tokens', () => {
		const w3c = JSON.stringify({ color: { $type: 'color', brand: { $value: '#fff' } }, space: { sm: { $value: '4px', $type: 'dimension' } } }, null, 2);
		const tokens = extractDesignTokens('design-tokens.json', w3c);
		assert.deepEqual(byName(tokens, 'color.brand'), { name: 'color.brand', value: '#fff', type: 'color', line: 4 });
		assert.equal(byName(tokens, 'space.sm')?.type, 'spacing');
		const sd = extractDesignTokens('tokens/base.tokens.json', JSON.stringify({ size: { sm: { value: '4px' } }, font: { base: { value: 'Inter' } } }));
		assert.equal(byName(sd, 'size.sm')?.type, 'spacing');
		assert.equal(byName(sd, 'font.base')?.type, 'font');
	});

	it('ignores package.json and non-token JSON, and invalid JSON', () => {
		assert.deepEqual(extractDesignTokens('package.json', '{"a":{"value":"x"}}'), []);
		assert.deepEqual(extractDesignTokens('tokens.json', '{not json'), []);
	});

	it('reads literal values from TS theme objects and skips computed ones', () => {
		const tokens = extractDesignTokens('src/theme.ts', "export const theme = { colors: { primary: '#123456', n: cx(1) }, radius: { md: 6 } as const };\nexport const darkTheme = { bg: '#000' };\nconst helper = { x: '#abc' };");
		assert.equal(byName(tokens, 'colors.primary')?.type, 'color');
		assert.equal(byName(tokens, 'colors.n'), undefined);
		assert.equal(byName(tokens, 'radius.md')?.value, '6');
		assert.equal(byName(tokens, 'darkTheme.bg')?.value, '#000');
		assert.equal(tokens.some(token => token.name.includes('helper') || token.value === '#abc'), false);
	});

	it('is bounded: size cap and token cap', () => {
		assert.deepEqual(extractDesignTokens('a.css', `:root{--a:1px;}${' '.repeat(300 * 1024)}`), []);
		const many = `:root {\n${Array.from({ length: 800 }, (_, index) => `--c-${index}: #${String(100 + (index % 800))};`).join('\n')}\n}`;
		assert.equal(extractDesignTokens('big.css', many).length, MAX_TOKENS_PER_FILE);
	});
});

describe('classification and colors', () => {
	it('classifies by value then name', () => {
		assert.equal(classifyTokenType('--x', '#fff'), 'color');
		assert.equal(classifyTokenType('--space-4', '1rem'), 'spacing');
		assert.equal(classifyTokenType('--header-height', '64px'), 'other');
		assert.equal(classifyTokenType('--color-text', 'var(--gray-900)'), 'color');
	});

	it('parses hex, rgb, hsl and the shadcn triple', () => {
		assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255 });
		assert.deepEqual(parseColor('rgb(1, 2, 3)'), { r: 1, g: 2, b: 3 });
		assert.deepEqual(parseColor('hsl(0 0% 100%)'), { r: 255, g: 255, b: 255 });
		assert.deepEqual(parseColor('0 0% 0%'), { r: 0, g: 0, b: 0 });
		assert.equal(parseColor('oklch(0.5 0.2 200)'), undefined);
	});
});

describe('detectDesignSystem', () => {
	it('detects Tailwind, shadcn, css variables and component dirs from paths and manifests', () => {
		const system = detectDesignSystem([
			{ path: 'package.json', text: '{"dependencies":{"tailwindcss":"^3","react":"18"}}' },
			{ path: 'components.json', text: '{"$schema":"https://ui.shadcn.com/schema.json"}' },
			{ path: 'tailwind.config.ts' },
			{ path: 'src/app/globals.css', text: ':root { --background: 0 0% 100%; }' },
			{ path: 'src/components/ui/button.tsx' },
			{ path: 'src/components/ui/card.tsx' },
			{ path: 'src/components/Header.tsx' },
			{ path: 'node_modules/x/tailwind.config.js' },
		]);
		assert.deepEqual(system.frameworks, ['tailwind', 'shadcn', 'css-variables']);
		assert.deepEqual(system.tokenFiles, ['tailwind.config.ts', 'src/app/globals.css']);
		assert.deepEqual(system.componentDirs.slice(0, 2), ['src/components', 'src/components/ui']);
		assert.match(system.summary, /tailwind, shadcn, css-variables; tokens in tailwind\.config\.ts/);
	});

	it('detects Tailwind v4 @theme CSS, MUI, Chakra, Bootstrap, SCSS and a styled theme', () => {
		assert.deepEqual(detectDesignSystem([{ path: 'src/app.css', text: '@import "tailwindcss";\n@theme { --color-x: #fff; }' }]).frameworks, ['tailwind', 'css-variables']);
		assert.deepEqual(detectDesignSystem([{ path: 'package.json', text: '{"dependencies":{"@mui/material":"5","@chakra-ui/react":"2","bootstrap":"5"}}' }]).frameworks, ['mui', 'chakra', 'bootstrap']);
		assert.deepEqual(detectDesignSystem([{ path: 'styles/_variables.scss', text: '$primary: #fff;' }]).frameworks, ['scss']);
		const styled = detectDesignSystem([{ path: 'package.json', text: '{"dependencies":{"styled-components":"6"}}' }, { path: 'src/theme.ts', text: "export const theme = { colors: { a: '#fff' } };" }]);
		assert.deepEqual(styled.frameworks, ['styled-theme']);
		assert.deepEqual(styled.tokenFiles, ['src/theme.ts']);
	});

	it('detects nothing for an ordinary project', () => {
		const system = detectDesignSystem([{ path: 'package.json', text: '{"dependencies":{"express":"4"}}' }, { path: 'src/index.ts' }, { path: 'src/styles/app.css', text: 'body { margin: 0 }' }]);
		assert.deepEqual(system, { frameworks: [], tokenFiles: [], componentDirs: [], summary: '' });
	});

	it('knows token paths', () => {
		for (const good of ['tailwind.config.js', 'src/styles/tokens.css', 'src/theme.ts', 'design-tokens.json', 'src/app/globals.css', 'a/b/_variables.scss', 'src/brand.tokens.json']) {
			assert.equal(isDesignTokenPath(good), true, good);
		}
		for (const bad of ['src/index.ts', 'node_modules/x/theme.ts', 'package.json', 'src/theme.test.ts', 'README.md']) {
			assert.equal(isDesignTokenPath(bad), false, bad);
		}
	});
});

describe('Design system block', () => {
	const files: Record<string, string> = {
		'tailwind.config.ts': "export default { theme: { extend: { colors: { primary: '#3b82f6' }, spacing: { 1: '4px', 2: '8px' }, fontFamily: { sans: ['Inter', 'sans-serif'] } } } };",
		'src/app/globals.css': ':root { --background: 0 0% 100%; --radius: 0.5rem; }',
		'package.json': '{"dependencies":{"tailwindcss":"3"}}',
		'src/components/ui/button.tsx': 'export const Button = () => null;',
	};
	const read = async (relative: string) => files[relative];

	it('lists frameworks, token files and key tokens within the cap and ends with the instruction', async () => {
		const block = await buildDesignSystemBlock(Object.keys(files), read, { manifests: [{ path: 'package.json', content: files['package.json'] }] });
		assert.match(block, /^Design system:\nDetected: tailwind, css-variables/);
		assert.match(block, /Token files: tailwind\.config\.ts, src\/app\/globals\.css/);
		assert.match(block, /Colors: colors\.primary=#3b82f6, --background=0 0% 100%/);
		assert.match(block, /Spacing: spacing\.1=4px, spacing\.2=8px/);
		assert.match(block, /Fonts: fontFamily\.sans=Inter, sans-serif/);
		assert.match(block, /Components: src\/components, src\/components\/ui/);
		assert.match(block.split('\n').at(-1) ?? '', /^Use these tokens/);
		assert.ok(block.length <= DESIGN_BLOCK_CAP, `${block.length}`);
		assert.equal(block, await buildDesignSystemBlock(Object.keys(files), read, { manifests: [{ path: 'package.json', content: files['package.json'] }] }), 'static');
	});

	it('is empty when nothing is detected and when the switch is off', async () => {
		assert.equal(await buildDesignSystemBlock(['src/index.ts'], async () => 'x'), '');
		assert.equal(await buildDesignSystemBlock(Object.keys(files), read, { env: { TEENVA_DESIGN_SYSTEM: '0' } }), '');
		assert.equal(designSystemEnabled({}), true);
		assert.equal(designSystemEnabled({ TEENVA_DESIGN_SYSTEM: 'off' }), false);
	});

	it('shrinks to fit the cap with many files and tokens', () => {
		const system = detectDesignSystem(Array.from({ length: 30 }, (_, index) => ({ path: `packages/app${index}/src/styles/some-long-directory-name/tokens.css`, text: ':root { --a: 1px; }' })));
		const tokens = [{ file: 'x', tokens: Array.from({ length: 40 }, (_, index) => ({ name: `--color-very-long-token-name-${index}`, value: '#123456', type: 'color' as const, line: 1 })) }];
		const block = formatDesignSystemBlock(system, tokens);
		assert.ok(block.length <= DESIGN_BLOCK_CAP, `${block.length}`);
		assert.match(block, /Use these tokens/);
	});

	it('does not break the small-task prompt trim', async () => {
		const block = await buildDesignSystemBlock(Object.keys(files), read, { manifests: [{ path: 'package.json', content: files['package.json'] }] });
		const map = buildRepoMap({ directories: [], files: Array.from({ length: 400 }, (_, index) => `src/mod${index % 40}/file${index}.ts`), manifests: [], lockfiles: [] });
		const withBlock = `${map}\n\n${block}`;
		const compact = compactRepoMap(withBlock);
		assert.ok(compact.length <= 4_600);
		assert.match(compact, /Compact map for a small task/);
		// A short map is returned whole, block included.
		assert.equal(compactRepoMap(`short map\n\n${block}`), `short map\n\n${block}`);
	});
});

describe('code index hook', () => {
	it('adds token symbols with the contract signature', () => {
		const file = extractFile('src/styles/tokens.css', ':root {\n  --color-primary: #3b82f6;\n  --space-4: 1rem;\n}\n');
		const tokens = file.symbols.filter(symbol => symbol.kind === 'token');
		assert.deepEqual(tokens.map(symbol => [symbol.name, symbol.signature, symbol.startLine]), [
			['--color-primary', 'type=color; value=#3b82f6', 2],
			['--space-4', 'type=spacing; value=1rem', 3],
		]);
	});

	it('adds nothing for ordinary code and when the switch is off', () => {
		assert.equal(extractFile('src/a.ts', 'export const colors = { a: "#fff" };').symbols.some(symbol => symbol.kind === 'token'), false);
		assert.deepEqual(tokenSymbols('a.css', ':root { --c: #fff; }', { TEENVA_DESIGN_SYSTEM: '0' }), []);
	});
});

describe('UI_TOKEN_NOTE', () => {
	it('is a short static note', () => {
		assert.ok(UI_TOKEN_NOTE.length <= 450);
		assert.match(UI_TOKEN_NOTE, /tokens/);
		assert.match(UI_TOKEN_NOTE, /raw hex/);
	});
});
