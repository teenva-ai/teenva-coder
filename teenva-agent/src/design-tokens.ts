/**
 * Design system detection and design token extraction (checklist 5.1.F1, 5.1.B1 client side).
 *
 * Everything here is pure: paths and file text in, plain data out. No file system, no editor, no network.
 * The editor reads a handful of candidate files and passes them in; the code index hooks
 * {@link extractDesignTokens} into its symbol extraction (symbols of kind `token`).
 *
 * Switch: `TEENVA_DESIGN_SYSTEM=0` (or `off`, `false`) turns off the prompt block and the token symbols.
 * Bounds: a file over {@link MAX_TOKEN_FILE_BYTES} is skipped, one file yields at most {@link MAX_TOKENS_PER_FILE} tokens.
 */

import type { ExtractedSymbol } from './code-index/extract.ts';

export type DesignFramework =
	| 'tailwind' | 'css-variables' | 'scss' | 'styled-theme' | 'mui' | 'chakra' | 'shadcn' | 'bootstrap'
	| 'mantine' | 'antd' | 'daisyui' | 'radix' | 'style-dictionary' | 'panda' | 'unocss' | 'vanilla-extract';

export type TokenType = 'color' | 'spacing' | 'font' | 'radius' | 'shadow' | 'breakpoint' | 'other';

export interface DesignToken {
	/** `--color-primary`, `$space-4`, `colors.primary.500`. */
	name: string;
	value: string;
	type: TokenType;
	line: number;
}

export interface DesignSystem {
	frameworks: DesignFramework[];
	tokenFiles: string[];
	componentDirs: string[];
	/** One line for logs and the prompt, empty when nothing was detected. */
	summary: string;
}

export const MAX_TOKEN_FILE_BYTES = 256 * 1024;
export const MAX_TOKENS_PER_FILE = 500;
export const MAX_TOKEN_FILES = 40;
export const DESIGN_BLOCK_CAP = 900;
export const DESIGN_BLOCK_FILES = 12;

const MAX_VALUE_CHARS = 120;

export function designSystemEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const raw = (env.TEENVA_DESIGN_SYSTEM ?? '').trim().toLowerCase();
	return !(raw === '0' || raw === 'off' || raw === 'false' || raw === 'no');
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

const IGNORED_PATH = /(?:^|\/)(?:node_modules|dist|build|out|\.next|\.nuxt|\.svelte-kit|coverage|vendor|\.git)\//;
const NOISE_FILE = /\.(?:d\.ts|test\.\w+|spec\.\w+|stories\.\w+|min\.\w+)$/i;

function normalizePath(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function baseName(filePath: string): string {
	return normalizePath(filePath).split('/').pop() ?? '';
}

function extOf(filePath: string): string {
	const base = baseName(filePath).toLowerCase();
	const dot = base.lastIndexOf('.');
	return dot < 0 ? '' : base.slice(dot);
}

const CSS_EXT = new Set(['.css', '.scss', '.sass', '.less', '.pcss', '.postcss']);
const SCRIPT_EXT = new Set(['.ts', '.js', '.mjs', '.cjs', '.mts', '.cts', '.tsx', '.jsx']);

export function isCssLikePath(filePath: string): boolean {
	return CSS_EXT.has(extOf(filePath));
}

const TAILWIND_CONFIG = /^tailwind\.config\.(?:js|cjs|mjs|ts|cts|mts)$/i;
const TOKEN_STEM = /^_?(?:tokens?|design-?tokens?|theme|themes|variables|vars|colors?|palette|spacing|typography|globals?|global|root|base|index|app|main|styles?|tailwind)$/i;
const TOKEN_STEM_STRICT = /^_?(?:tokens?|design-?tokens?|theme|themes|variables|vars|colors?|palette|spacing|typography|tailwind)$/i;
const TOKEN_DIR = /(?:^|\/)(?:tokens?|design-?tokens?|theme|themes|styles?|design-system)\//i;

/** True for a path that may hold design tokens. Cheap path-only test used to choose which files to read. */
export function isDesignTokenPath(filePath: string): boolean {
	const normalized = normalizePath(filePath);
	if (IGNORED_PATH.test(normalized) || NOISE_FILE.test(normalized)) {
		return false;
	}
	const base = baseName(normalized);
	if (TAILWIND_CONFIG.test(base)) {
		return true;
	}
	const ext = extOf(normalized);
	const stem = base.slice(0, base.length - ext.length).replace(/\.(?:tokens?|theme)$/i, '');
	if (/\.(?:tokens?|theme)\.\w+$/i.test(base) && (ext === '.json' || SCRIPT_EXT.has(ext) || CSS_EXT.has(ext))) {
		return true;
	}
	if (ext === '.json') {
		return /^(?:tokens?|design-?tokens?|theme|palette)$/i.test(stem) || /(?:^|\/)(?:tokens?|design-?tokens?)\//i.test(normalized);
	}
	if (SCRIPT_EXT.has(ext)) {
		return TOKEN_STEM_STRICT.test(stem) || (TOKEN_DIR.test(normalized) && /^(?:tokens?|theme|colors?|palette|spacing|typography|index)$/i.test(stem) && /(?:tokens?|theme)/i.test(normalized));
	}
	if (CSS_EXT.has(ext)) {
		return TOKEN_STEM.test(stem) || /(?:^|\/)(?:tokens?|design-?tokens?|theme|themes)\//i.test(normalized);
	}
	return false;
}

// ---------------------------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------------------------

const COLOR_VALUE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\))$/i;
const HSL_TRIPLE = /^\d+(?:\.\d+)?(?:deg)?[\s,]+\d+(?:\.\d+)?%[\s,]+\d+(?:\.\d+)?%(?:\s*\/\s*[\d.]+%?)?$/;

export function isColorValue(value: string): boolean {
	const trimmed = value.trim();
	return COLOR_VALUE.test(trimmed) || HSL_TRIPLE.test(trimmed);
}

function nameSegments(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

const COLOR_SEGMENTS = new Set(['color', 'colors', 'colour', 'bg', 'background', 'foreground', 'fill', 'stroke', 'palette']);
const FONT_SEGMENTS = new Set(['font', 'fonts', 'typeface', 'typography', 'leading', 'tracking', 'text', 'family', 'fontfamily']);
const SPACING_SEGMENTS = new Set(['spacing', 'space', 'gap', 'padding', 'margin', 'inset', 'gutter', 'size', 'sizes', 'sizing']);
const SEMANTIC_COLOR_NAMES = new Set(['primary', 'secondary', 'accent', 'muted', 'destructive', 'success', 'warning', 'danger', 'error', 'info', 'card', 'popover', 'ring', 'input', 'border']);

/** The kind of token from its name and value. A literal color value wins over the name. */
export function classifyTokenType(name: string, value: string): TokenType {
	const trimmed = value.trim();
	if (COLOR_VALUE.test(trimmed) || HSL_TRIPLE.test(trimmed)) {
		return 'color';
	}
	const segments = nameSegments(name);
	const has = (...words: string[]) => segments.some(segment => words.includes(segment));
	if (has('shadow', 'shadows', 'elevation')) {
		return 'shadow';
	}
	if (has('radius', 'radii', 'rounded', 'corner')) {
		return 'radius';
	}
	if (has('breakpoint', 'breakpoints', 'screen', 'screens')) {
		return 'breakpoint';
	}
	if (segments.some(segment => COLOR_SEGMENTS.has(segment))) {
		return 'color';
	}
	if (segments.some(segment => FONT_SEGMENTS.has(segment))) {
		return 'font';
	}
	if (segments.some(segment => SPACING_SEGMENTS.has(segment))) {
		return 'spacing';
	}
	if (segments.length === 1 && SEMANTIC_COLOR_NAMES.has(segments[0]) && /^var\(/.test(trimmed)) {
		return 'color';
	}
	return 'other';
}

function cleanValue(value: string): string {
	return value.replace(/\s+/g, ' ').replace(/\s*!(?:default|important)\s*$/i, '').trim().slice(0, MAX_VALUE_CHARS);
}

// ---------------------------------------------------------------------------------------------
// Colors (shared with token-lint)
// ---------------------------------------------------------------------------------------------

export interface Rgb {
	r: number;
	g: number;
	b: number;
}

function hslToRgb(h: number, s: number, l: number): Rgb {
	const hue = ((h % 360) + 360) % 360 / 360;
	const sat = Math.min(1, Math.max(0, s));
	const light = Math.min(1, Math.max(0, l));
	if (sat === 0) {
		const gray = Math.round(light * 255);
		return { r: gray, g: gray, b: gray };
	}
	const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
	const p = 2 * light - q;
	const channel = (t: number) => {
		let x = t;
		if (x < 0) { x += 1; }
		if (x > 1) { x -= 1; }
		if (x < 1 / 6) { return p + (q - p) * 6 * x; }
		if (x < 1 / 2) { return q; }
		if (x < 2 / 3) { return p + (q - p) * (2 / 3 - x) * 6; }
		return p;
	};
	return { r: Math.round(channel(hue + 1 / 3) * 255), g: Math.round(channel(hue) * 255), b: Math.round(channel(hue - 1 / 3) * 255) };
}

/** Hex, rgb(), hsl() and the shadcn `H S% L%` triple to RGB. Undefined for anything else (oklch, var(), named colors). */
export function parseColor(value: string): Rgb | undefined {
	const text = value.trim().toLowerCase();
	const hex = /^#([0-9a-f]{3,8})$/.exec(text);
	if (hex) {
		const digits = hex[1];
		if (digits.length === 3 || digits.length === 4) {
			return { r: parseInt(digits[0] + digits[0], 16), g: parseInt(digits[1] + digits[1], 16), b: parseInt(digits[2] + digits[2], 16) };
		}
		if (digits.length === 6 || digits.length === 8) {
			return { r: parseInt(digits.slice(0, 2), 16), g: parseInt(digits.slice(2, 4), 16), b: parseInt(digits.slice(4, 6), 16) };
		}
		return undefined;
	}
	const fn = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(text);
	const parts = (fn ? fn[2] : text).split(/[\s,/]+/).filter(Boolean);
	if (fn && fn[1].startsWith('rgb') && parts.length >= 3) {
		const nums = parts.slice(0, 3).map(part => part.endsWith('%') ? parseFloat(part) * 2.55 : parseFloat(part));
		return nums.some(Number.isNaN) ? undefined : { r: Math.round(nums[0]), g: Math.round(nums[1]), b: Math.round(nums[2]) };
	}
	if ((fn && fn[1].startsWith('hsl') && parts.length >= 3) || (!fn && HSL_TRIPLE.test(text))) {
		const h = parseFloat(parts[0]);
		const s = parseFloat(parts[1]) / 100;
		const l = parseFloat(parts[2]) / 100;
		return [h, s, l].some(Number.isNaN) ? undefined : hslToRgb(h, s, l);
	}
	return undefined;
}

export function colorDistance(a: Rgb, b: Rgb): number {
	return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

// ---------------------------------------------------------------------------------------------
// CSS / SCSS / Less
// ---------------------------------------------------------------------------------------------

const THEME_SELECTOR = /(?:^|[\s,>+~])(?::root|html|body|:host|\.dark|\.light|\.theme[\w-]*|\.[\w-]*-theme|\[data-[\w-]*(?:theme|mode|color)[^\]]*\]|\[class[~^$*|]?=[^\]]*\]|@theme|@layer\s+(?:base|theme|tokens))(?![\w-])/i;

/** Replaces comments with spaces, keeping newlines so line numbers stay right. */
export function blankComments(text: string, lineComments: boolean): string {
	let out = '';
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		const next = text[i + 1];
		if (ch === '"' || ch === '\'') {
			let j = i + 1;
			while (j < text.length && text[j] !== ch && text[j] !== '\n') {
				j += text[j] === '\\' ? 2 : 1;
			}
			out += text.slice(i, j + 1);
			i = j + 1;
		} else if (ch === '/' && next === '*') {
			const end = text.indexOf('*/', i + 2);
			const stop = end < 0 ? text.length : end + 2;
			out += text.slice(i, stop).replace(/[^\n]/g, ' ');
			i = stop;
		} else if (lineComments && ch === '/' && next === '/' && text[i - 1] !== ':') {
			let j = i;
			while (j < text.length && text[j] !== '\n') {
				j++;
			}
			out += ' '.repeat(j - i);
			i = j;
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

export function extractCssTokens(filePath: string, text: string): DesignToken[] {
	const ext = extOf(filePath);
	const scss = ext === '.scss' || ext === '.sass';
	const less = ext === '.less';
	const source = blankComments(text, scss || less);
	const tokens: DesignToken[] = [];
	const stack: string[] = [];
	let buffer = '';
	let bufferLine = 1;
	let line = 1;
	let paren = 0;
	const flush = () => {
		const declaration = buffer.trim();
		buffer = '';
		if (!declaration || tokens.length >= MAX_TOKENS_PER_FILE) {
			return;
		}
		const custom = /^(--[\w-]+)\s*:\s*([\s\S]+)$/.exec(declaration);
		if (custom) {
			if (custom[1].startsWith('--tw-') || !stack.some(selector => THEME_SELECTOR.test(selector))) {
				return;
			}
			const value = cleanValue(custom[2]);
			if (value) {
				tokens.push({ name: custom[1], value, type: classifyTokenType(custom[1], value), line: bufferLine });
			}
			return;
		}
		const variable = scss ? /^(\$[\w-]+)\s*:\s*([\s\S]+)$/.exec(declaration) : less ? /^(@[\w-]+)\s*:\s*([\s\S]+)$/.exec(declaration) : undefined;
		if (variable && stack.length === 0) {
			const value = cleanValue(variable[2]);
			if (value) {
				tokens.push({ name: variable[1], value, type: classifyTokenType(variable[1], value), line: bufferLine });
			}
		}
	};
	for (let i = 0; i < source.length; i++) {
		const ch = source[i];
		if (ch === '\n') {
			line++;
		}
		if (ch === '(') {
			paren++;
		} else if (ch === ')') {
			paren = Math.max(0, paren - 1);
		}
		if (paren === 0 && ch === '{') {
			stack.push(buffer.trim().replace(/\s+/g, ' '));
			buffer = '';
			continue;
		}
		if (paren === 0 && ch === '}') {
			flush();
			stack.pop();
			continue;
		}
		if (paren === 0 && ch === ';') {
			flush();
			continue;
		}
		if (buffer.length === 0 && /\s/.test(ch)) {
			continue;
		}
		if (buffer.length === 0) {
			bufferLine = line;
		}
		if (buffer.length < 600) {
			buffer += ch;
		}
	}
	flush();
	if (ext === '.sass') {
		// Indented syntax has no braces or semicolons; read `$var: value` lines.
		const seen = new Set(tokens.map(token => token.name));
		text.split('\n').forEach((raw, index) => {
			const match = /^(\$[\w-]+)\s*:\s*(.+)$/.exec(raw);
			if (match && !seen.has(match[1]) && tokens.length < MAX_TOKENS_PER_FILE) {
				tokens.push({ name: match[1], value: cleanValue(match[2]), type: classifyTokenType(match[1], match[2]), line: index + 1 });
			}
		});
	}
	return tokens;
}

// ---------------------------------------------------------------------------------------------
// JSON tokens (W3C design tokens `$value`, Style Dictionary `value`)
// ---------------------------------------------------------------------------------------------

function jsonType(declared: string | undefined, name: string, value: string): TokenType {
	const kind = (declared ?? '').toLowerCase();
	if (kind === 'color') {
		return 'color';
	}
	if (kind === 'shadow') {
		return 'shadow';
	}
	if (kind === 'fontfamily' || kind === 'fontweight' || kind === 'typography' || kind === 'fontsize' || kind === 'lineheight' || kind === 'letterspacing') {
		return 'font';
	}
	const byName = classifyTokenType(name, value);
	if (byName !== 'other') {
		return byName;
	}
	if (kind === 'dimension' || kind === 'spacing' || kind === 'sizing') {
		return 'spacing';
	}
	return 'other';
}

function stringifyJsonValue(value: unknown): string | undefined {
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (Array.isArray(value)) {
		const parts = value.filter(item => typeof item === 'string' || typeof item === 'number');
		return parts.length > 0 ? parts.join(', ') : undefined;
	}
	if (value && typeof value === 'object') {
		try {
			return JSON.stringify(value);
		} catch {
			return undefined;
		}
	}
	return undefined;
}

export function extractJsonTokens(text: string): DesignToken[] {
	let root: unknown;
	try {
		root = JSON.parse(text);
	} catch {
		return [];
	}
	if (!root || typeof root !== 'object') {
		return [];
	}
	const tokens: DesignToken[] = [];
	let cursor = 0;
	const lineOfKey = (key: string): number => {
		let found = text.indexOf(`"${key}"`, cursor);
		if (found < 0) {
			found = text.indexOf(`"${key}"`);
		} else {
			cursor = found + key.length;
		}
		if (found < 0) {
			return 1;
		}
		let line = 1;
		for (let i = 0; i < found; i++) {
			if (text.charCodeAt(i) === 10) {
				line++;
			}
		}
		return line;
	};
	const walk = (node: Record<string, unknown>, path: string[], inheritedType: string | undefined, depth: number) => {
		if (depth > 12 || tokens.length >= MAX_TOKENS_PER_FILE) {
			return;
		}
		const groupType = typeof node.$type === 'string' ? node.$type : inheritedType;
		for (const [key, child] of Object.entries(node)) {
			if (tokens.length >= MAX_TOKENS_PER_FILE) {
				return;
			}
			if (key.startsWith('$') || !child || typeof child !== 'object' || Array.isArray(child)) {
				continue;
			}
			const record = child as Record<string, unknown>;
			const childPath = [...path, key];
			const line = lineOfKey(key);
			const raw = '$value' in record ? record.$value : ('value' in record && (typeof record.value !== 'object' || Array.isArray(record.value)) ? record.value : undefined);
			if (raw !== undefined) {
				const value = stringifyJsonValue(raw);
				if (value !== undefined) {
					const name = childPath.join('.');
					const declared = typeof record.$type === 'string' ? record.$type : typeof record.type === 'string' ? record.type : groupType;
					const cleaned = cleanValue(value);
					tokens.push({ name, value: cleaned, type: jsonType(declared, name, cleaned), line });
				}
				continue;
			}
			walk(record, childPath, groupType, depth + 1);
		}
	};
	walk(root as Record<string, unknown>, [], undefined, 0);
	return tokens;
}

// ---------------------------------------------------------------------------------------------
// TS / JS object literals (conservative: only literal values)
// ---------------------------------------------------------------------------------------------

interface Leaf {
	path: string[];
	value: string;
	line: number;
}

const MAX_PARSE_STEPS = 400_000;

function parseObjectLiteral(src: string, start: number): Leaf[] {
	const leaves: Leaf[] = [];
	const lineStarts: number[] = [0];
	for (let i = 0; i < src.length; i++) {
		if (src.charCodeAt(i) === 10) {
			lineStarts.push(i + 1);
		}
	}
	const lineAt = (index: number): number => {
		let low = 0;
		let high = lineStarts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (lineStarts[mid] <= index) {
				low = mid;
			} else {
				high = mid - 1;
			}
		}
		return low + 1;
	};
	let p = start;
	let steps = 0;
	const tick = () => {
		steps++;
		if (steps > MAX_PARSE_STEPS) {
			throw new Error('parse budget');
		}
	};
	const skipWs = () => {
		for (;;) {
			tick();
			const ch = src[p];
			if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
				p++;
			} else if (ch === '/' && src[p + 1] === '/') {
				while (p < src.length && src[p] !== '\n') {
					p++;
				}
			} else if (ch === '/' && src[p + 1] === '*') {
				const end = src.indexOf('*/', p + 2);
				p = end < 0 ? src.length : end + 2;
			} else {
				return;
			}
		}
	};
	const readString = (): string | undefined => {
		const quote = src[p];
		let j = p + 1;
		let out = '';
		while (j < src.length) {
			tick();
			const ch = src[j];
			if (ch === '\\') {
				out += src[j + 1] ?? '';
				j += 2;
				continue;
			}
			if (quote === '`' && ch === '$' && src[j + 1] === '{') {
				p = j;
				return undefined;
			}
			if (ch === quote) {
				p = j + 1;
				return out;
			}
			if (ch === '\n' && quote !== '`') {
				break;
			}
			out += ch;
			j++;
		}
		return undefined;
	};
	// Moves past one expression to the next top-level `,` or closer. Strings and brackets are balanced.
	const skipExpression = () => {
		let depth = 0;
		while (p < src.length) {
			tick();
			const ch = src[p];
			if (ch === '"' || ch === '\'' || ch === '`') {
				const quote = ch;
				p++;
				while (p < src.length && src[p] !== quote) {
					p += src[p] === '\\' ? 2 : 1;
					tick();
				}
				p++;
				continue;
			}
			if (ch === '/' && (src[p + 1] === '/' || src[p + 1] === '*')) {
				skipWs();
				continue;
			}
			if (ch === '{' || ch === '[' || ch === '(') {
				depth++;
			} else if (ch === '}' || ch === ']' || ch === ')') {
				if (depth === 0) {
					return;
				}
				depth--;
			} else if (ch === ',' && depth === 0) {
				return;
			}
			p++;
		}
	};
	const parseValue = (path: string[], line: number, depth: number) => {
		skipWs();
		const ch = src[p];
		if (ch === '{') {
			parseObject(path, depth + 1);
			return;
		}
		if (ch === '[') {
			p++;
			const parts: string[] = [];
			for (;;) {
				skipWs();
				if (p >= src.length || src[p] === ']') {
					p++;
					break;
				}
				if (src[p] === '"' || src[p] === '\'' || src[p] === '`') {
					const text = readString();
					if (text === undefined) {
						skipExpression();
					} else {
						parts.push(text);
					}
				} else if (/[-\d.]/.test(src[p])) {
					const match = /^-?\d*\.?\d+/.exec(src.slice(p, p + 24));
					if (match) {
						parts.push(match[0]);
						p += match[0].length;
					} else {
						skipExpression();
					}
				} else {
					skipExpression();
				}
				skipWs();
				if (src[p] === ',') {
					p++;
				} else if (src[p] !== ']') {
					skipExpression();
				}
			}
			if (parts.length > 0) {
				leaves.push({ path, value: parts.join(', '), line });
			}
			return;
		}
		let literal: string | undefined;
		if (ch === '"' || ch === '\'' || ch === '`') {
			literal = readString();
		} else {
			const match = /^-?(?:\d+\.?\d*|\.\d+)/.exec(src.slice(p, p + 24));
			if (match) {
				literal = match[0];
				p += match[0].length;
			}
		}
		skipWs();
		if (literal !== undefined && (src[p] === ',' || src[p] === '}' || /^as\s+const\b/.test(src.slice(p, p + 10)))) {
			leaves.push({ path, value: literal, line });
			return;
		}
		skipExpression();
	};
	const parseObject = (path: string[], depth: number) => {
		if (depth > 12) {
			skipExpression();
			return;
		}
		p++; // {
		for (;;) {
			skipWs();
			if (p >= src.length) {
				return;
			}
			if (src[p] === '}') {
				p++;
				return;
			}
			if (src[p] === ',') {
				p++;
				continue;
			}
			if (src.startsWith('...', p)) {
				skipExpression();
				continue;
			}
			const line = lineAt(p);
			let key: string | undefined;
			if (src[p] === '"' || src[p] === '\'' || src[p] === '`') {
				key = readString();
			} else if (src[p] === '[') {
				skipExpression();
				continue;
			} else {
				const match = /^[A-Za-z0-9_$.-]+/.exec(src.slice(p, p + 80));
				if (match) {
					key = match[0];
					p += match[0].length;
				}
			}
			skipWs();
			if (key === undefined || src[p] !== ':') {
				skipExpression();
				continue;
			}
			p++;
			parseValue([...path, key], line, depth);
			skipWs();
			if (src[p] !== ',' && src[p] !== '}') {
				skipExpression();
			}
		}
	};
	try {
		skipWs();
		if (src[p] === '{') {
			parseObject([], 0);
		}
	} catch {
		// a budget stop keeps whatever was read so far
	}
	return leaves;
}

const TAILWIND_TYPE: Record<string, TokenType> = {
	colors: 'color', backgroundcolor: 'color', textcolor: 'color', bordercolor: 'color', fill: 'color', stroke: 'color',
	spacing: 'spacing', padding: 'spacing', margin: 'spacing', gap: 'spacing', width: 'spacing', height: 'spacing', maxwidth: 'spacing', minwidth: 'spacing', inset: 'spacing',
	fontfamily: 'font', fontsize: 'font', fontweight: 'font', lineheight: 'font', letterspacing: 'font',
	borderradius: 'radius',
	boxshadow: 'shadow', dropshadow: 'shadow',
	screens: 'breakpoint',
};

function leafName(path: string[]): string {
	const kept = path.filter(segment => segment !== 'DEFAULT');
	return kept.join('.');
}

function themeObjectStart(text: string): number {
	const match = /\btheme\s*:\s*\{/.exec(text);
	return match ? match.index + match[0].length - 1 : -1;
}

export function extractTailwindConfigTokens(text: string): DesignToken[] {
	const start = themeObjectStart(text);
	if (start < 0) {
		return [];
	}
	const tokens: DesignToken[] = [];
	for (const leaf of parseObjectLiteral(text, start)) {
		const path = leaf.path[0] === 'extend' ? leaf.path.slice(1) : leaf.path;
		if (path.length < 2) {
			continue;
		}
		const type = TAILWIND_TYPE[path[0].toLowerCase()];
		if (!type) {
			continue;
		}
		const name = leafName(path);
		const value = cleanValue(leaf.value);
		tokens.push({ name, value, type: type === 'spacing' && isColorValue(value) ? 'color' : type, line: leaf.line });
		if (tokens.length >= MAX_TOKENS_PER_FILE) {
			break;
		}
	}
	return tokens;
}

const GENERIC_THEME_VAR = /^(?:theme|tokens?|designtokens?|defaulttheme|config|design|ds)$/i;
const THEME_VAR_NAME = /theme|token|color|palette|spacing|space|typograph|font|radius|shadow|breakpoint|size/i;
const THEME_FACTORY = /\b(?:createTheme|extendTheme|createSystem|defineTokens|createStitches|defineConfig)\s*\(\s*\{/g;
const THEME_DECL = /(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*\{/g;
const THEME_DEFAULT = /(?:^|\n)\s*(?:export\s+default|module\.exports\s*=)\s*\{/g;

export function extractScriptThemeTokens(text: string): DesignToken[] {
	const tokens: DesignToken[] = [];
	const seen = new Set<string>();
	const push = (leaves: Leaf[], prefix: string[]) => {
		for (const leaf of leaves) {
			const path = [...prefix, ...leaf.path.filter(segment => segment !== 'extend')];
			const name = leafName(path);
			if (!name || seen.has(name) || tokens.length >= MAX_TOKENS_PER_FILE) {
				continue;
			}
			seen.add(name);
			const value = cleanValue(leaf.value);
			tokens.push({ name, value, type: classifyTokenType(name, value), line: leaf.line });
		}
	};
	for (const match of text.matchAll(THEME_DECL)) {
		const varName = match[1];
		if (!THEME_VAR_NAME.test(varName)) {
			continue;
		}
		const open = match.index + match[0].length - 1;
		push(parseObjectLiteral(text, open), GENERIC_THEME_VAR.test(varName) ? [] : [varName]);
	}
	for (const match of text.matchAll(THEME_FACTORY)) {
		push(parseObjectLiteral(text, match.index + match[0].length - 1), []);
	}
	for (const match of text.matchAll(THEME_DEFAULT)) {
		push(parseObjectLiteral(text, match.index + match[0].length - 1), []);
	}
	return tokens;
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/** Tokens of one file, in file order. Empty for a file that is not a token or theme file, or over the size cap. */
export function extractDesignTokens(filePath: string, text: string): DesignToken[] {
	if (!text || text.length > MAX_TOKEN_FILE_BYTES) {
		return [];
	}
	const normalized = normalizePath(filePath);
	if (IGNORED_PATH.test(normalized) || NOISE_FILE.test(normalized)) {
		return [];
	}
	const ext = extOf(normalized);
	const base = baseName(normalized);
	try {
		if (CSS_EXT.has(ext)) {
			return extractCssTokens(normalized, text).slice(0, MAX_TOKENS_PER_FILE);
		}
		if (!isDesignTokenPath(normalized)) {
			return [];
		}
		if (ext === '.json') {
			return extractJsonTokens(text).slice(0, MAX_TOKENS_PER_FILE);
		}
		if (SCRIPT_EXT.has(ext)) {
			return (TAILWIND_CONFIG.test(base) ? extractTailwindConfigTokens(text) : extractScriptThemeTokens(text)).slice(0, MAX_TOKENS_PER_FILE);
		}
	} catch {
		return [];
	}
	return [];
}

/** Most token symbols one file adds to the code index. */
export const MAX_TOKEN_SYMBOLS = 200;

/**
 * Tokens of a file as code-index symbols (contract: `kind: 'token'`, `signature: 'type=<t>; value=<v>'`).
 * Empty for files that are not token or theme files, and when `TEENVA_DESIGN_SYSTEM=0`.
 */
export function tokenSymbols(filePath: string, text: string, env: Record<string, string | undefined> = process.env): ExtractedSymbol[] {
	if (!designSystemEnabled(env) || !text) {
		return [];
	}
	return extractDesignTokens(filePath, text).slice(0, MAX_TOKEN_SYMBOLS).map(token => ({
		name: token.name,
		kind: 'token',
		startLine: token.line,
		endLine: token.line,
		signature: `type=${token.type}; value=${token.value}`,
	}));
}

// ---------------------------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------------------------

export interface DesignSystemFile {
	path: string;
	text?: string;
}

const DEP_FRAMEWORKS: Array<[RegExp, DesignFramework]> = [
	[/^tailwindcss$|^@tailwindcss\//, 'tailwind'],
	[/^@mui\/material$|^@mui\/joy$/, 'mui'],
	[/^@chakra-ui\//, 'chakra'],
	[/^bootstrap$|^react-bootstrap$/, 'bootstrap'],
	[/^@mantine\/core$/, 'mantine'],
	[/^antd$/, 'antd'],
	[/^daisyui$/, 'daisyui'],
	[/^@radix-ui\/themes$/, 'radix'],
	[/^style-dictionary$/, 'style-dictionary'],
	[/^@pandacss\/dev$/, 'panda'],
	[/^unocss$|^@unocss\//, 'unocss'],
	[/^@vanilla-extract\//, 'vanilla-extract'],
];
const STYLED_DEPS = /^(?:styled-components|@emotion\/(?:react|styled)|@stitches\/react)$/;

const COMPONENT_DIR_NAMES = new Set(['components', 'component', 'ui', 'design-system', 'primitives', 'widgets', 'atoms', 'molecules']);
const COMPONENT_EXT = new Set(['.tsx', '.jsx', '.vue', '.svelte']);

function packageDeps(text: string): string[] {
	try {
		const parsed = JSON.parse(text) as Record<string, unknown>;
		const names: string[] = [];
		for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
			const group = parsed[key];
			if (group && typeof group === 'object') {
				names.push(...Object.keys(group as Record<string, unknown>));
			}
		}
		return names;
	} catch {
		return [];
	}
}

const THEME_BLOCK_TEXT = /(?:^|[\s}])(?::root|\[data-theme[^\]]*\]|\.dark|@theme(?:\s+inline)?)\s*(?:,[^{]*)?\{[^}]*--[\w-]+\s*:/;

const TOKEN_FILE_PRIORITY = (path: string): number => {
	const base = baseName(path);
	if (TAILWIND_CONFIG.test(base)) { return 0; }
	if (/token|theme/i.test(base)) { return 1; }
	return 2;
};

export function detectDesignSystem(files: DesignSystemFile[]): DesignSystem {
	const frameworks = new Set<DesignFramework>();
	const tokenFiles: string[] = [];
	const deps: string[] = [];
	let themeFile = false;
	let scssVariables = false;
	let themeProvider = false;
	const dirCounts = new Map<string, number>();
	for (const file of files) {
		const normalized = normalizePath(file.path);
		if (IGNORED_PATH.test(normalized)) {
			continue;
		}
		const base = baseName(normalized);
		const ext = extOf(normalized);
		const text = file.text !== undefined && file.text.length <= MAX_TOKEN_FILE_BYTES ? file.text : undefined;
		if (base === 'package.json' && text) {
			deps.push(...packageDeps(text));
			continue;
		}
		if (COMPONENT_EXT.has(ext) && !NOISE_FILE.test(normalized)) {
			const parts = normalized.split('/').slice(0, -1);
			const at = parts.findIndex(part => COMPONENT_DIR_NAMES.has(part));
			if (at >= 0) {
				const prefix = parts.slice(0, at + 1).join('/');
				dirCounts.set(prefix, (dirCounts.get(prefix) ?? 0) + 1);
				if (parts[at + 1] === 'ui') {
					const withUi = parts.slice(0, at + 2).join('/');
					dirCounts.set(withUi, (dirCounts.get(withUi) ?? 0) + 1);
				}
			}
		}
		if (base === 'components.json') {
			if (!text || /shadcn|"tailwind"|"aliases"|"rsc"/.test(text)) {
				frameworks.add('shadcn');
			}
			continue;
		}
		if (TAILWIND_CONFIG.test(base)) {
			frameworks.add('tailwind');
			tokenFiles.push(normalized);
			continue;
		}
		if (/^(?:panda|uno|unocss)\.config\./i.test(base)) {
			frameworks.add(/^panda/i.test(base) ? 'panda' : 'unocss');
		}
		if (/^style-dictionary\.config\.|^config\.json$/i.test(base) && /style-dictionary/i.test(normalized + (text ?? '').slice(0, 400))) {
			frameworks.add('style-dictionary');
		}
		if (text && (ext === '.tsx' || ext === '.jsx' || ext === '.ts' || ext === '.js') && /\bThemeProvider\b/.test(text)) {
			themeProvider = true;
		}
		if (CSS_EXT.has(ext)) {
			let isTokenCss = false;
			if (text) {
				if (/@import\s+["']tailwindcss|@tailwind\s+(?:base|components|utilities)|@theme\b/.test(text)) {
					frameworks.add('tailwind');
				}
				if (THEME_BLOCK_TEXT.test(text)) {
					frameworks.add('css-variables');
					isTokenCss = true;
				}
				if ((ext === '.scss' || ext === '.sass') && /^\s*\$[\w-]+\s*:/m.test(text)) {
					scssVariables = true;
					isTokenCss = true;
				}
				if (/^\s*@[\w-]+\s*:/m.test(text) && ext === '.less' && isDesignTokenPath(normalized)) {
					isTokenCss = true;
				}
			} else if (isDesignTokenPath(normalized) && TOKEN_STEM_STRICT.test(base.slice(0, base.length - ext.length))) {
				isTokenCss = true;
				if (ext === '.scss' || ext === '.sass') {
					scssVariables = true;
				}
			}
			if (isTokenCss) {
				tokenFiles.push(normalized);
			}
			continue;
		}
		if (isDesignTokenPath(normalized)) {
			if (ext === '.json') {
				if (text === undefined || extractJsonTokens(text).length > 0) {
					tokenFiles.push(normalized);
					if (text && /"\$value"|"\$type"/.test(text) === false && /"value"/.test(text)) {
						frameworks.add('style-dictionary');
					}
				}
			} else if (SCRIPT_EXT.has(ext)) {
				themeFile = true;
				if (text === undefined || extractScriptThemeTokens(text).length > 0) {
					tokenFiles.push(normalized);
				}
			}
		}
	}
	for (const dep of deps) {
		for (const [pattern, framework] of DEP_FRAMEWORKS) {
			if (pattern.test(dep)) {
				frameworks.add(framework);
			}
		}
		if (STYLED_DEPS.test(dep) && (themeFile || themeProvider)) {
			frameworks.add('styled-theme');
		}
	}
	if (scssVariables) {
		frameworks.add('scss');
	}
	const order: DesignFramework[] = ['tailwind', 'shadcn', 'mui', 'chakra', 'mantine', 'antd', 'radix', 'bootstrap', 'daisyui', 'styled-theme', 'vanilla-extract', 'panda', 'unocss', 'style-dictionary', 'css-variables', 'scss'];
	const detectedFrameworks = order.filter(framework => frameworks.has(framework));
	const sortedFiles = [...new Set(tokenFiles)]
		.sort((a, b) => TOKEN_FILE_PRIORITY(a) - TOKEN_FILE_PRIORITY(b) || a.length - b.length || a.localeCompare(b))
		.slice(0, MAX_TOKEN_FILES);
	const componentDirs = [...dirCounts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
		.slice(0, 6)
		.map(([dir]) => dir);
	const parts: string[] = [];
	if (detectedFrameworks.length > 0) {
		parts.push(detectedFrameworks.join(', '));
	}
	if (sortedFiles.length > 0) {
		parts.push(`tokens in ${sortedFiles.slice(0, 3).join(', ')}${sortedFiles.length > 3 ? ` (+${sortedFiles.length - 3})` : ''}`);
	}
	return {
		frameworks: detectedFrameworks,
		tokenFiles: sortedFiles,
		componentDirs,
		summary: parts.join('; '),
	};
}

// ---------------------------------------------------------------------------------------------
// Prompt block
// ---------------------------------------------------------------------------------------------

export const DESIGN_BLOCK_TITLE = 'Design system:';
const DESIGN_BLOCK_INSTRUCTION = 'Use these tokens and existing classes for UI edits; no raw hex or px values.';

function shorten(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * The prompt block: detected frameworks, token files, key tokens by type, one instruction.
 * Empty when nothing was detected. Deterministic, so the prompt prefix stays stable. Never longer than `cap`.
 */
export function formatDesignSystemBlock(
	system: DesignSystem,
	tokens: ReadonlyArray<{ file: string; tokens: readonly DesignToken[] }>,
	cap = DESIGN_BLOCK_CAP,
): string {
	if (system.frameworks.length === 0 && system.tokenFiles.length === 0) {
		return '';
	}
	const all = tokens.flatMap(entry => entry.tokens);
	const unique = <T extends DesignToken>(items: T[]): T[] => {
		const seen = new Set<string>();
		return items.filter(item => !seen.has(item.name) && !!seen.add(item.name));
	};
	const colors = unique(all.filter(token => token.type === 'color'));
	const spacing = unique(all.filter(token => token.type === 'spacing' && /^[\d.]+(?:px|rem|em)?$/.test(token.value)));
	const fonts = unique(all.filter(token => token.type === 'font' && /[A-Za-z]{3,}/.test(token.value) && !/^[\d.]+(?:px|rem|em)?$/.test(token.value) && /family|sans|serif|mono|display|body|heading/i.test(token.name)));
	const render = (files: number, nColors: number, nSpacing: number, nFonts: number): string => {
		const lines = [DESIGN_BLOCK_TITLE];
		if (system.frameworks.length > 0) {
			lines.push(`Detected: ${system.frameworks.join(', ')}`);
		}
		if (files > 0 && system.tokenFiles.length > 0) {
			const shown = system.tokenFiles.slice(0, files);
			lines.push(`Token files: ${shown.join(', ')}${system.tokenFiles.length > shown.length ? ` (+${system.tokenFiles.length - shown.length} more)` : ''}`);
		}
		if (nColors > 0 && colors.length > 0) {
			lines.push(`Colors: ${colors.slice(0, nColors).map(token => `${token.name}=${shorten(token.value, 22)}`).join(', ')}`);
		}
		if (nSpacing > 0 && spacing.length > 0) {
			lines.push(`Spacing: ${spacing.slice(0, nSpacing).map(token => `${token.name}=${token.value}`).join(', ')}`);
		}
		if (nFonts > 0 && fonts.length > 0) {
			lines.push(`Fonts: ${fonts.slice(0, nFonts).map(token => `${token.name}=${shorten(token.value, 40)}`).join(' | ')}`);
		}
		if (system.componentDirs.length > 0) {
			lines.push(`Components: ${system.componentDirs.slice(0, 3).join(', ')}`);
		}
		lines.push(DESIGN_BLOCK_INSTRUCTION);
		return lines.join('\n');
	};
	const files = Math.min(DESIGN_BLOCK_FILES, system.tokenFiles.length);
	const steps: Array<[number, number, number, number]> = [
		[files, 8, 8, 3], [files, 6, 6, 2], [files, 4, 4, 2], [Math.min(files, 6), 4, 4, 1], [Math.min(files, 4), 3, 3, 1], [Math.min(files, 3), 0, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0],
	];
	for (const [f, c, s, n] of steps) {
		const text = render(f, c, s, n);
		if (text.length <= cap) {
			return text;
		}
	}
	return shorten(render(0, 0, 0, 0), cap);
}

/**
 * Detects the design system and builds the prompt block. The reader returns the text of a path, or undefined.
 * Reads at most `maxReads` token candidates. Returns '' when the switch is off or nothing is detected.
 */
export async function buildDesignSystemBlock(
	paths: readonly string[],
	read: (path: string) => Promise<string | undefined>,
	options: { manifests?: ReadonlyArray<{ path: string; content: string }>; maxReads?: number; env?: Record<string, string | undefined> } = {},
): Promise<string> {
	if (!designSystemEnabled(options.env)) {
		return '';
	}
	const clean = paths.map(normalizePath).filter(item => !IGNORED_PATH.test(item));
	const candidates = clean.filter(isDesignTokenPath)
		.sort((a, b) => TOKEN_FILE_PRIORITY(a) - TOKEN_FILE_PRIORITY(b) || a.length - b.length || a.localeCompare(b))
		.slice(0, options.maxReads ?? 24);
	const texts = new Map<string, string>();
	for (const candidate of candidates) {
		const text = await read(candidate);
		if (text) {
			texts.set(candidate, text);
		}
	}
	const files: DesignSystemFile[] = [];
	for (const manifest of options.manifests ?? []) {
		if (baseName(manifest.path) === 'package.json') {
			files.push({ path: manifest.path, text: manifest.content });
		}
	}
	for (const item of clean) {
		if (baseName(item) === 'package.json') {
			continue;
		}
		files.push({ path: item, text: texts.get(item) });
	}
	const system = detectDesignSystem(files);
	if (system.frameworks.length === 0 && system.tokenFiles.length === 0) {
		return '';
	}
	const extracted = system.tokenFiles.slice(0, DESIGN_BLOCK_FILES).map(file => ({ file, tokens: extractDesignTokens(file, texts.get(file) ?? '') }));
	return formatDesignSystemBlock(system, extracted);
}
