/**
 * Shared exclusion pipeline for code indexing and repo scans.
 * Combines default noise dirs, binary extensions, .gitignore, and .teenvaignore.
 * Nested ignore files are scoped to their directory (git semantics).
 */

import { GENERATED_DIRS, isGeneratedPath } from './generated.ts';

export const DEFAULT_SKIP_DIRS = new Set([
	...GENERATED_DIRS,
	'.teenva',
	'out',
	'build',
	'coverage',
	'target',
	'vendor',
	'.idea',
	'.vscode',
	'Pods',
	'.yarn',
]);

const BINARY_EXT = new Set([
	'.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svg',
	'.pdf', '.zip', '.gz', '.tgz', '.bz2', '.7z', '.rar', '.xz',
	'.woff', '.woff2', '.ttf', '.otf', '.eot',
	'.mp3', '.mp4', '.mov', '.avi', '.webm', '.wav', '.ogg',
	'.exe', '.dll', '.so', '.dylib', '.o', '.a', '.class', '.jar',
	'.wasm', '.bin', '.dat', '.sqlite', '.db', '.parquet',
	'.pyc', '.pyo', '.lock',
]);

export interface IgnoreRule {
	pattern: string;
	negated: boolean;
	dirOnly: boolean;
	anchored: boolean;
	/** Directory of the ignore file ('' = workspace root). Patterns apply under this dir. */
	baseDir: string;
}

export interface IgnoreSet {
	rules: IgnoreRule[];
}

export function parseIgnoreText(text: string, baseDir = ''): IgnoreRule[] {
	const scopedBase = normalize(baseDir);
	const rules: IgnoreRule[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) {
			continue;
		}
		let pattern = line;
		let negated = false;
		if (pattern.startsWith('!')) {
			negated = true;
			pattern = pattern.slice(1);
		}
		pattern = pattern.replace(/\\ /g, ' ').trim();
		if (!pattern) {
			continue;
		}
		const dirOnly = pattern.endsWith('/');
		if (dirOnly) {
			pattern = pattern.slice(0, -1);
		}
		const anchored = pattern.startsWith('/');
		if (anchored) {
			pattern = pattern.slice(1);
		}
		rules.push({ pattern, negated, dirOnly, anchored, baseDir: scopedBase });
	}
	return rules;
}

export function mergeIgnoreSets(...sets: Array<IgnoreSet | undefined>): IgnoreSet {
	const rules: IgnoreRule[] = [];
	for (const set of sets) {
		if (set?.rules.length) {
			rules.push(...set.rules);
		}
	}
	return { rules };
}

/**
 * Load ignore rules from files. `path` may be nested (`packages/api/.gitignore`);
 * rules are scoped to that directory.
 */
export function loadIgnoreFromFiles(contents: Array<{ path: string; content: string }>): IgnoreSet {
	const rules: IgnoreRule[] = [];
	for (const file of contents) {
		const normalized = normalize(file.path);
		const slash = normalized.lastIndexOf('/');
		// Root `.gitignore` → ''; nested `packages/api/.gitignore` → `packages/api`.
		const baseDir = slash === -1 ? '' : normalized.slice(0, slash);
		rules.push(...parseIgnoreText(file.content, baseDir));
	}
	return { rules };
}

export function isBinaryPath(filePath: string): boolean {
	const base = baseName(filePath);
	const dot = base.lastIndexOf('.');
	if (dot <= 0) {
		return false;
	}
	return BINARY_EXT.has(base.slice(dot).toLowerCase());
}

export function hasSkippedDir(filePath: string): boolean {
	return normalize(filePath).split('/').some(part => DEFAULT_SKIP_DIRS.has(part));
}

/** True when the path should be omitted from indexing / maps. */
export function shouldExcludePath(filePath: string, ignore?: IgnoreSet): boolean {
	const normalized = normalize(filePath);
	if (!normalized || normalized === '.') {
		return true;
	}
	if (hasSkippedDir(normalized) || isBinaryPath(normalized) || isGeneratedPath(normalized)) {
		return true;
	}
	if (!ignore || ignore.rules.length === 0) {
		return false;
	}
	return matchesIgnore(normalized, ignore);
}

export function vscodeExcludeGlob(extra: string[] = []): string {
	const parts = [
		...[...DEFAULT_SKIP_DIRS].map(dir => `**/${dir}/**`),
		...extra,
	];
	return `{${parts.join(',')}}`;
}

/** True when `.gitignore` rules cover a path. A later rule wins, as in git. */
export function isIgnoredByRules(filePath: string, rules: readonly IgnoreRule[]): boolean {
	return matchesIgnore(normalize(filePath), { rules: [...rules] });
}

function matchesIgnore(filePath: string, ignore: IgnoreSet): boolean {
	let excluded = false;
	for (const rule of ignore.rules) {
		const hit = matchRule(filePath, rule);
		if (!hit) {
			continue;
		}
		excluded = !rule.negated;
	}
	return excluded;
}

function matchRule(filePath: string, rule: IgnoreRule): boolean {
	const pattern = rule.pattern;
	if (!pattern) {
		return false;
	}
	const baseDir = rule.baseDir || '';
	if (baseDir) {
		if (filePath !== baseDir && !filePath.startsWith(`${baseDir}/`)) {
			return false;
		}
	}
	const relative = baseDir
		? (filePath === baseDir ? '' : filePath.slice(baseDir.length + 1))
		: filePath;
	if (!relative && !rule.dirOnly) {
		return false;
	}
	const target = relative || filePath;

	if (rule.dirOnly) {
		// A name without a slash matches a folder at any depth. A pattern with a slash starts at the folder of the ignore file.
		const parts = target.split('/');
		if (!rule.anchored && !pattern.includes('/')) {
			const name = globToRegExp(pattern, true);
			return parts.some(part => name.test(part));
		}
		const folder = globToRegExp(pattern, true);
		return parts.some((_, index) => folder.test(parts.slice(0, index + 1).join('/')));
	}

	// Nested ignore: patterns are relative to baseDir (git behavior).
	const anchored = rule.anchored || Boolean(baseDir);
	const expression = globToRegExp(pattern, anchored);
	if (expression.test(target) || expression.test(baseName(target))) {
		return true;
	}
	if (!anchored && !pattern.includes('/')) {
		return target.split('/').some(part => globToRegExp(pattern, true).test(part));
	}
	return false;
}

function globToRegExp(pattern: string, anchored: boolean): RegExp {
	let source = '';
	for (let index = 0; index < pattern.length; index++) {
		if (pattern.startsWith('**/', index)) {
			source += '(?:.*/)?';
			index += 2;
			continue;
		}
		const char = pattern[index];
		if (char === '*' && pattern[index + 1] === '*') {
			source += '.*';
			index++;
			continue;
		}
		if (char === '*') {
			source += '[^/]*';
			continue;
		}
		if (char === '?') {
			source += '[^/]';
			continue;
		}
		// A character class, as in `[Bb]in/`.
		const set = char === '[' ? /^\[([!^]?)([^\]\\/]+)\]/.exec(pattern.slice(index)) : null;
		if (set) {
			source += `[${set[1] ? '^' : ''}${set[2]!.replace(/[[^]/g, '\\$&')}]`;
			index += set[0].length - 1;
			continue;
		}
		source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
	}
	const body = anchored ? `^${source}$` : `(^|/)${source}$`;
	return new RegExp(body);
}

function normalize(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function baseName(filePath: string): string {
	const normalized = normalize(filePath);
	const slash = normalized.lastIndexOf('/');
	return slash === -1 ? normalized : normalized.slice(slash + 1);
}
