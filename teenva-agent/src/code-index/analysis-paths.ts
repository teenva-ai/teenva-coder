/**
 * Path and symbol classifiers shared by the static-analysis modules (patterns, quality, refactor signals, docs sync).
 * Pure, except for `readWorkspaceFile`. The rule behind every one of them: when in doubt, treat a file as "not ours to judge", so an
 * analysis stays quiet instead of flagging vendored, generated, test or framework-owned code.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { classifyTest } from './expand.ts';
import { isGeneratedPath } from './generated.ts';

/** Read-only access to the index tables. `CodeIntel` satisfies it. */
export interface IndexReader {
	rows<T>(sql: string, ...params: Array<string | number>): T[];
}

const VENDORED_SEGMENTS = new Set([
	'node_modules', 'vendor', 'vendors', 'third_party', 'third-party', 'thirdparty', 'external', 'externals',
	'dist', 'build', 'out', 'target', 'bower_components', 'site-packages', '.venv', 'venv', 'generated', '__generated__',
	'__snapshots__', 'migrations', 'fixtures', 'fixture', '.next', '.nuxt', '.svelte-kit', 'coverage', 'Pods',
]);

/** Source languages the structural checks understand. Markdown, JSON, YAML and SQL are data or prose, not code to judge. */
const CODE_LANGUAGES = new Set([
	'typescript', 'javascript', 'python', 'go', 'rust', 'java', 'kotlin', 'swift', 'ruby', 'php', 'csharp', 'cpp', 'c', 'svelte', 'vue',
]);

const BRACE_LANGUAGES = new Set(['typescript', 'javascript', 'go', 'rust', 'java', 'kotlin', 'swift', 'php', 'csharp', 'cpp', 'c', 'svelte', 'vue']);

export function isCodeLanguage(language: string): boolean {
	return CODE_LANGUAGES.has(language);
}

export function hasCodeExtension(filePath: string): boolean {
	return /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|scala|vue|svelte)$/i.test(filePath);
}

export function usesBraces(language: string): boolean {
	return BRACE_LANGUAGES.has(language);
}

export function normalizePathText(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isTestPath(filePath: string): boolean {
	const normalized = normalizePathText(filePath);
	return classifyTest(normalized).isTest || /(?:^|\/)(?:__tests__|__mocks__|e2e|cypress|playwright)\//.test(normalized) || /\.(?:stories|story)\.[a-z]+$/i.test(normalized) || /(?:^|\/)conftest\.py$/.test(normalized);
}

export function isVendoredPath(filePath: string): boolean {
	return normalizePathText(filePath).split('/').slice(0, -1).some(segment => VENDORED_SEGMENTS.has(segment));
}

export function isDeclarationFile(filePath: string): boolean {
	return /\.d\.[cm]?ts$/.test(filePath);
}

/**
 * Files a framework loads by convention, so no import points at them and their exports look unused:
 * Next/Nuxt/SvelteKit routes, migrations, config files, Django modules, Storybook, tool entry files.
 */
export function isFrameworkConventionFile(filePath: string): boolean {
	const normalized = normalizePathText(filePath);
	const base = normalized.slice(normalized.lastIndexOf('/') + 1);
	if (/^(?:page|layout|loading|error|not-found|template|default|route|middleware|instrumentation|global-error|opengraph-image|sitemap|robots|manifest)\.[cm]?[jt]sx?$/.test(base)) {
		return true;
	}
	if (/^\+(?:page|layout|server|error)(?:\.[a-z]+)*\.[jt]s$|^\+(?:page|layout|error)\.svelte$/.test(base)) {
		return true;
	}
	if (/\.config\.[cm]?[jt]s$/.test(base) || /^(?:babel|jest|vitest|vite|webpack|rollup|eslint|prettier|tailwind|postcss|gulpfile|gruntfile|karma)\b/i.test(base)) {
		return true;
	}
	if (/^(?:setup|conftest|manage|wsgi|asgi|settings|urls|celery|fabfile|noxfile|__main__|__init__)\.py$/.test(base)) {
		return true;
	}
	if (/(?:^|\/)(?:pages|routes|migrations|migrate|seeds|seeders|alembic\/versions|cmd|bin|scripts|\.storybook|\.github)\//.test(normalized)) {
		return true;
	}
	// Entry files at the top of a package (`main.ts`, `src/index.ts`, `cmd/server.go`) are loaded by the runtime, not imported.
	return /^(?:main|index|app|server|cli|extension|bootstrap|start|run)\.[a-z]+$/.test(base) && normalized.split('/').length <= 3;
}

/** The files the structural checks should judge: real source, not generated, vendored, a test or a type declaration. */
export function isJudgeablePath(filePath: string, language = ''): boolean {
	const normalized = normalizePathText(filePath);
	if (language ? !isCodeLanguage(language) : !hasCodeExtension(normalized)) {
		return false;
	}
	return !isGeneratedPath(normalized) && !isVendoredPath(normalized) && !isTestPath(normalized) && !isDeclarationFile(normalized);
}

/** Classes, interfaces and similar type declarations, after normalising the raw Tree-sitter or regex kind. */
export function isTypeKind(kind: string): boolean {
	return /(?:^|_)(?:class|interface|struct|trait|protocol|enum)(?:_|$)|^(?:class|interface|struct|trait|protocol)\b|^(?:data|sealed|enum) class\b/.test(kind);
}

export function isClassKind(kind: string): boolean {
	return /(?:^|_)class(?:_|$)|^(?:class|data class|sealed class|actor|object)$/.test(kind);
}

export function isCallableKind(kind: string): boolean {
	return /^(?:function|method|constructor|func|fun|fn|def|pub fn|method_definition|method_declaration|function_declaration|function_definition|function_item|generator_function_declaration|constructor_declaration|lexical_declaration|const|let|var|arrow_function)$/.test(kind);
}

/** Source file name without directories and extensions (`a/b/user.service.ts` -> `user.service`). */
export function fileStem(filePath: string): string {
	const base = filePath.slice(filePath.lastIndexOf('/') + 1);
	const dot = base.lastIndexOf('.');
	return dot > 0 ? base.slice(0, dot) : base;
}

/** Text of a workspace file, or undefined when it is outside the workspace, unreadable or larger than `maxChars`. */
export function readWorkspaceFile(root: string, relativePath: string, maxChars = 1_500_000): string | undefined {
	try {
		const resolvedRoot = path.resolve(root);
		const full = path.resolve(resolvedRoot, relativePath);
		if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
			return undefined;
		}
		const text = readFileSync(full, 'utf8');
		return text.length > maxChars ? undefined : text;
	} catch {
		return undefined;
	}
}
