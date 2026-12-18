/**
 * Token-usage lint (checklist 5.3.F2). Pure: text and tokens in, a capped list of findings out.
 *
 * Finds raw hex / rgb() / hsl() colors, px/rem spacing and font-size values, arbitrary Tailwind values
 * (`p-[13px]`, `text-[#123456]`) and inline style literals. When an equal token exists (or, for colors, one within a
 * small RGB distance) the suggestion names it. Values off the spacing or type scale are flagged as `off-scale`. The
 * scale comes from the tokens; with no spacing tokens a 4px grid is assumed, with no font tokens a default type scale.
 *
 * Switch: `TEENVA_UI_LINT=0` (or `off`, `false`) removes the `ui_lint` tool. The functions here do not read it.
 */

import { blankComments, colorDistance, parseColor, type Rgb } from './design-tokens.ts';

export type TokenLintKind = 'css' | 'tailwind' | 'jsx';

export type TokenLintRule = 'raw-color' | 'raw-spacing' | 'raw-font-size' | 'off-scale' | 'arbitrary-value' | 'inline-style';

export interface LintToken {
	name: string;
	value: string;
	type: string;
}

export interface TokenLintIssue {
	line: number;
	column: number;
	rule: TokenLintRule;
	found: string;
	suggestion: string;
}

export interface TokenLintOptions {
	kind: TokenLintKind;
	/** Most findings returned. Default 50. */
	max?: number;
	/** Spacing grid in px when there are no spacing tokens. Default 4. */
	grid?: number;
	/** RGB distance (0 to 441) under which a color counts as near a token. Default 12. */
	colorTolerance?: number;
	/** Treat `//` as a comment. Default true for tailwind and jsx, false for css (set it for scss and less). */
	lineComments?: boolean;
}

export const DEFAULT_LINT_CAP = 50;
export const DEFAULT_TYPE_SCALE = [10, 11, 12, 13, 14, 15, 16, 18, 20, 24, 28, 30, 32, 36, 40, 48, 56, 60, 64, 72, 96];

const SPACING_PROPS = /^(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$|^(?:gap|row-gap|column-gap|grid-gap)$|^(?:inset|top|right|bottom|left)$/;
const LENGTH = /(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)\b/g;
const COLOR_LITERAL = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?)\(\s*[\d.]+[^)]*\)/g;
const COLOR_ONE = /^(?:#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})|(?:rgba?|hsla?)\(.*\))$/;
const TAILWIND_ARBITRARY = /(?<![\w-])((?:[\w-]+:)*)(-?[a-z][\w-]*?)-\[([^\]\s]+)\]/g;
const TW_SPACING_PREFIX = /^-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left)$/;
const TW_COLOR_PREFIX = /^(?:bg|text|border|border-[xytrblse]|ring|ring-offset|fill|stroke|from|via|to|shadow|outline|accent|caret|decoration|divide|placeholder)$/;

function toPx(amount: number, unit: string): number {
	return unit === 'px' ? amount : amount * 16;
}

function roundPx(value: number): number {
	return Math.round(value * 100) / 100;
}

function tokenRef(token: LintToken): string {
	if (token.name.startsWith('--')) {
		return `use var(${token.name})`;
	}
	if (token.name.startsWith('$') || token.name.startsWith('@')) {
		return `use ${token.name}`;
	}
	return `use token ${token.name}`;
}

interface Scale {
	/** px value to the first token of that value. */
	byPx: Map<number, LintToken>;
	sorted: number[];
	/** px of a single-unit base token such as Tailwind v4 `--spacing`. */
	base?: number;
}

function buildScale(tokens: readonly LintToken[], type: 'spacing' | 'font'): Scale {
	const byPx = new Map<number, LintToken>();
	let base: number | undefined;
	for (const token of tokens) {
		if (token.type !== type) {
			continue;
		}
		const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)$/.exec(token.value.trim());
		if (!match) {
			continue;
		}
		const px = roundPx(toPx(parseFloat(match[1]), match[2]));
		if (type === 'spacing' && /^(?:--)?spacing$/.test(token.name) && px > 0) {
			base = px;
		}
		if (px > 0 && !byPx.has(px)) {
			byPx.set(px, token);
		}
	}
	return { byPx, sorted: [...byPx.keys()].sort((a, b) => a - b), base };
}

function nearest(sorted: readonly number[], px: number): number | undefined {
	let best: number | undefined;
	for (const candidate of sorted) {
		if (best === undefined || Math.abs(candidate - px) < Math.abs(best - px)) {
			best = candidate;
		}
	}
	return best;
}

class Linter {
	readonly issues: TokenLintIssue[] = [];

	private readonly lineStarts: number[] = [0];

	private readonly colors: Array<{ token: LintToken; rgb: Rgb }> = [];

	private readonly spacing: Scale;

	private readonly font: Scale;

	private readonly seen = new Set<string>();

	private readonly options: Required<Pick<TokenLintOptions, 'max' | 'grid' | 'colorTolerance'>>;

	constructor(text: string, tokens: readonly LintToken[], options: Required<Pick<TokenLintOptions, 'max' | 'grid' | 'colorTolerance'>>) {
		this.options = options;
		for (let i = 0; i < text.length; i++) {
			if (text.charCodeAt(i) === 10) {
				this.lineStarts.push(i + 1);
			}
		}
		for (const token of tokens) {
			if (token.type === 'color') {
				const rgb = parseColor(token.value);
				if (rgb) {
					this.colors.push({ token, rgb });
				}
			}
		}
		this.spacing = buildScale(tokens, 'spacing');
		this.font = buildScale(tokens, 'font');
	}

	get full(): boolean {
		return this.issues.length >= this.options.max;
	}

	position(index: number): { line: number; column: number } {
		let low = 0;
		let high = this.lineStarts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (this.lineStarts[mid] <= index) {
				low = mid;
			} else {
				high = mid - 1;
			}
		}
		return { line: low + 1, column: index - this.lineStarts[low] + 1 };
	}

	add(index: number, rule: TokenLintRule, found: string, suggestion: string): void {
		if (this.full) {
			return;
		}
		const key = `${index}:${rule}`;
		if (this.seen.has(key)) {
			return;
		}
		this.seen.add(key);
		this.issues.push({ ...this.position(index), rule, found, suggestion });
	}

	colorSuggestion(literal: string, forTailwind: boolean): string {
		const rgb = parseColor(literal);
		let best: { token: LintToken; distance: number } | undefined;
		if (rgb) {
			for (const candidate of this.colors) {
				const distance = colorDistance(rgb, candidate.rgb);
				if (!best || distance < best.distance) {
					best = { token: candidate.token, distance };
				}
			}
		}
		if (best && best.distance === 0) {
			return forTailwind ? `use the theme color ${best.token.name} (${best.token.value})` : tokenRef(best.token);
		}
		if (best && best.distance <= this.options.colorTolerance) {
			return `${forTailwind ? `use the theme color ${best.token.name}` : tokenRef(best.token)} (${best.token.value}, near ${literal})`;
		}
		return this.colors.length > 0 ? 'no token matches this color; reuse a palette token or add one' : 'define a color token and reference it';
	}

	/** Color literals in a declaration value. Fallbacks inside `var(...)` are skipped. */
	colorsIn(value: string, base: number, ruleOverride?: TokenLintRule): void {
		for (const match of value.matchAll(COLOR_LITERAL)) {
			if (insideVar(value, match.index)) {
				continue;
			}
			this.add(base + match.index, ruleOverride ?? 'raw-color', match[0], this.colorSuggestion(match[0], false));
		}
	}

	/** One `prop: value` declaration, or an inline-style entry. */
	declaration(prop: string, value: string, valueIndex: number, inline: boolean): void {
		if (this.full || prop.startsWith('--')) {
			return;
		}
		const lower = prop.toLowerCase();
		const wrap = (rule: TokenLintRule): TokenLintRule => (inline ? 'inline-style' : rule);
		if (/color|background|border|outline|fill|stroke|shadow/.test(lower)) {
			this.colorsIn(value, valueIndex, inline ? 'inline-style' : undefined);
		}
		const spacingProp = SPACING_PROPS.test(lower);
		const fontSize = lower === 'font-size';
		if (!spacingProp && !fontSize) {
			return;
		}
		for (const match of value.matchAll(LENGTH)) {
			if (insideVar(value, match.index)) {
				continue;
			}
			const amount = parseFloat(match[1]);
			if (amount === 0) {
				continue;
			}
			const px = roundPx(toPx(Math.abs(amount), match[2]));
			const sign = amount < 0 ? -1 : 1;
			const found = `${prop}: ${match[0]}`;
			const index = valueIndex + match.index;
			if (fontSize) {
				this.checkScale(index, found, px, this.font, 'raw-font-size', wrap, sign);
			} else {
				this.checkScale(index, found, px, this.spacing, 'raw-spacing', wrap, sign);
			}
		}
	}

	private checkScale(index: number, found: string, px: number, scale: Scale, rule: TokenLintRule, wrap: (rule: TokenLintRule) => TokenLintRule, sign: number): void {
		const isFont = rule === 'raw-font-size';
		const exact = scale.byPx.get(px);
		if (exact && sign > 0) {
			this.add(index, wrap(rule), found, tokenRef(exact));
			return;
		}
		if (scale.base && !isFont) {
			const steps = px / scale.base;
			if (Number.isInteger(steps * 2)) {
				this.add(index, wrap(rule), found, `use calc(var(--spacing) * ${steps})`);
			} else {
				this.add(index, wrap('off-scale'), found, `not a multiple of the ${scale.base}px spacing unit`);
			}
			return;
		}
		if (scale.sorted.length > 0) {
			const close = nearest(scale.sorted, px);
			const token = close === undefined ? undefined : scale.byPx.get(close);
			this.add(index, wrap('off-scale'), found, token ? `off the scale; nearest is ${token.name} (${token.value}), ${tokenRef(token)}` : 'off the scale');
			return;
		}
		if (isFont) {
			if (!DEFAULT_TYPE_SCALE.includes(px)) {
				const close = nearest(DEFAULT_TYPE_SCALE, px);
				this.add(index, wrap('off-scale'), found, `not in the default type scale; nearest is ${close}px`);
			}
			return;
		}
		const grid = this.options.grid;
		if (px % grid !== 0 && px !== grid / 2) {
			const close = Math.round(px / grid) * grid;
			this.add(index, wrap('off-scale'), found, `off the ${grid}px grid; nearest is ${close}px`);
		}
	}

	/** Tailwind arbitrary values such as `p-[13px]` or `bg-[#123456]`. */
	arbitrary(source: string): void {
		for (const match of source.matchAll(TAILWIND_ARBITRARY)) {
			if (this.full) {
				return;
			}
			const [whole, variants, prefix, inner] = match;
			const found = whole;
			const start = match.index + variants.length;
			const value = inner.replace(/_/g, ' ');
			if (COLOR_ONE.test(value)) {
				if (TW_COLOR_PREFIX.test(prefix) || /^(?:bg|text|border)/.test(prefix)) {
					this.add(start, 'arbitrary-value', found, this.colorSuggestion(value, true));
				}
				continue;
			}
			const length = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)$/.exec(value);
			if (!length) {
				continue;
			}
			const px = roundPx(toPx(parseFloat(length[1]), length[2]));
			if (px === 0) {
				continue;
			}
			if (TW_SPACING_PREFIX.test(prefix)) {
				const exact = this.spacing.byPx.get(Math.abs(px));
				const grid = this.spacing.base ?? this.options.grid;
				if (exact) {
					this.add(start, 'arbitrary-value', found, tokenRef(exact));
				} else if (this.spacing.sorted.length > 0 && !this.spacing.base) {
					const close = nearest(this.spacing.sorted, Math.abs(px));
					const token = close === undefined ? undefined : this.spacing.byPx.get(close);
					this.add(start, 'off-scale', found, token ? `off the scale; nearest is ${token.name} (${token.value})` : 'off the scale');
				} else if (Math.abs(px) % grid === 0) {
					this.add(start, 'arbitrary-value', found, `use the scale class ${prefix}-${roundPx(Math.abs(px) / grid)}`);
				} else {
					this.add(start, 'off-scale', found, `off the ${grid}px grid; nearest is ${Math.round(Math.abs(px) / grid) * grid}px`);
				}
			} else if (prefix === 'text') {
				const exact = this.font.byPx.get(px);
				if (exact) {
					this.add(start, 'arbitrary-value', found, tokenRef(exact));
				} else if (this.font.sorted.length > 0) {
					const close = nearest(this.font.sorted, px);
					const token = close === undefined ? undefined : this.font.byPx.get(close);
					this.add(start, 'off-scale', found, token ? `off the scale; nearest is ${token.name} (${token.value})` : 'off the scale');
				} else if (!DEFAULT_TYPE_SCALE.includes(px)) {
					this.add(start, 'off-scale', found, `not in the default type scale; nearest is ${nearest(DEFAULT_TYPE_SCALE, px)}px`);
				} else {
					this.add(start, 'arbitrary-value', found, 'use a text-* size class');
				}
			}
		}
	}
}

/** True when `index` is inside an unclosed `var(`, where a literal is only a fallback. */
function insideVar(value: string, index: number): boolean {
	const open = value.lastIndexOf('var(', index);
	if (open < 0) {
		return false;
	}
	let depth = 0;
	for (let i = open + 3; i < index; i++) {
		if (value[i] === '(') {
			depth++;
		} else if (value[i] === ')') {
			depth--;
		}
	}
	return depth > 0;
}

function kebab(name: string): string {
	return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

const CSS_DECLARATION = /(?:^|[;{}\s])([a-zA-Z-]+)\s*:\s*([^;{}\n]+)/g;
const INLINE_STYLE = /style\s*=\s*(?:\{\{([\s\S]*?)\}\}|"([^"]*)"|'([^']*)')/g;
const INLINE_ENTRY = /([A-Za-z-]+)\s*:\s*(?:'([^']*)'|"([^"]*)"|`([^`$]*)`|(-?(?:\d+\.?\d*|\.\d+)))/g;

/** Lint source text against the workspace's tokens. Findings are in file order and capped. */
export function lintTokenUsage(text: string, tokens: readonly LintToken[], options: TokenLintOptions): TokenLintIssue[] {
	const max = Math.max(1, Math.min(options.max ?? DEFAULT_LINT_CAP, 500));
	const linter = new Linter(text, tokens, { max: Number.MAX_SAFE_INTEGER, grid: options.grid ?? 4, colorTolerance: options.colorTolerance ?? 12 });
	const source = blankComments(text, options.lineComments ?? options.kind !== 'css');
	if (options.kind === 'css') {
		for (const match of source.matchAll(CSS_DECLARATION)) {
			const prop = match[1];
			const value = match[2];
			const valueIndex = match.index + match[0].length - value.length;
			linter.declaration(prop, value, valueIndex, false);
		}
	} else {
		linter.arbitrary(source);
		if (options.kind === 'jsx') {
			for (const block of source.matchAll(INLINE_STYLE)) {
				const body = block[1] ?? block[2] ?? block[3] ?? '';
				const bodyIndex = block.index + block[0].indexOf(body);
				const quoted = block[1] === undefined;
				if (quoted) {
					// HTML / Svelte / Vue `style="a: b; c: d"` holds CSS declarations.
					for (const decl of body.matchAll(CSS_DECLARATION)) {
						linter.declaration(decl[1], decl[2], bodyIndex + decl.index + decl[0].length - decl[2].length, true);
					}
					continue;
				}
				for (const entry of body.matchAll(INLINE_ENTRY)) {
					const prop = kebab(entry[1]);
					const literal = entry[2] ?? entry[3] ?? entry[4];
					const numeric = entry[5];
					const value = literal ?? (numeric !== undefined && (SPACING_PROPS.test(prop) || prop === 'font-size') ? `${numeric}px` : undefined);
					if (value === undefined) {
						continue;
					}
					const entryIndex = bodyIndex + entry.index + entry[0].length - (literal ?? numeric ?? '').length - (literal !== undefined ? 1 : 0);
					linter.declaration(prop, value, entryIndex, true);
				}
			}
		}
	}
	return linter.issues
		.sort((a, b) => a.line - b.line || a.column - b.column)
		.slice(0, max);
}

/** Findings as text for the `ui_lint` tool: one line each, then a count. */
export function formatTokenLint(issues: readonly TokenLintIssue[], label: string, truncated = false): string {
	if (issues.length === 0) {
		return `ui_lint: no violations in ${label}.`;
	}
	const lines = issues.map(issue => `${label}:${issue.line}:${issue.column} ${issue.rule} ${issue.found} -> ${issue.suggestion}`);
	return [`ui_lint: ${issues.length} violation${issues.length === 1 ? '' : 's'} in ${label}${truncated ? ' (capped)' : ''}.`, ...lines].join('\n');
}

export function uiLintEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !/^(0|off|false|no)$/i.test((env.TEENVA_UI_LINT ?? '').trim());
}
