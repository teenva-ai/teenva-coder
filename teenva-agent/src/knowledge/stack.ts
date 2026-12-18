/**
 * Stack handling of the knowledge engine.
 *
 * `resolveStack` is the port of `resolve_stack` in knowledge_engine.py (aliases, implications, the `web` policy, words in
 * the query). `detectStack` derives the stack of a workspace from its manifests and file extensions and returns only tokens
 * of the shared vocabulary compiled into the pack (`backend/knowledge/tools/vocab.yaml`): the engine's hard filter matches
 * stack tokens against rule tokens exactly, so a token the vocabulary does not know would silently remove rules.
 */

import type { KnowledgeStack } from './api.ts';
import type { CompiledVocab } from './pack.ts';
import { asciiLower, normalizePath, pyStrip } from './tokenizer.ts';

export interface ResolvedStack {
	languages: Set<string>;
	frameworks: Set<string>;
	domains: Set<string>;
}

export type StackInput = Partial<KnowledgeStack> | readonly string[] | string | null | undefined;

function extOf(path: string): string {
	const slash = normalizePath(path).lastIndexOf('/');
	const base = normalizePath(path).slice(slash + 1);
	const dot = base.lastIndexOf('.');
	return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function resolveStack(vocab: CompiledVocab, stack: StackInput, activePaths?: readonly string[], text = '', mentions = true): ResolvedStack {
	const langs = new Set<string>();
	const fws = new Set<string>();
	const doms = new Set<string>();

	const add = (token: unknown, kind: 'languages' | 'frameworks' | 'domains' | null): void => {
		const t = asciiLower(pyStrip(String(token)));
		if (!t) {
			return;
		}
		if (kind === null || kind === 'languages') {
			const t2 = vocab.aliases.languages.get(t) ?? t;
			if (vocab.languages.has(t2)) {
				langs.add(t2);
				return;
			}
		}
		if (kind === null || kind === 'frameworks') {
			const t2 = vocab.aliases.frameworks.get(t) ?? t;
			if (vocab.frameworks.has(t2)) {
				fws.add(t2);
				return;
			}
		}
		if (kind === null || kind === 'domains') {
			const t2 = vocab.aliases.domains.get(t) ?? t;
			if (vocab.domains.has(t2)) {
				doms.add(t2);
				return;
			}
		}
		if (kind === 'languages') {
			langs.add(t);
		} else if (kind === 'frameworks') {
			fws.add(t);
		} else if (kind === 'domains') {
			doms.add(t);
		}
	};

	if (stack && typeof stack === 'object' && !Array.isArray(stack)) {
		const s = stack as Record<string, unknown>;
		for (const [key, kind] of [['languages', 'languages'], ['language', 'languages'], ['frameworks', 'frameworks'],
			['framework', 'frameworks'], ['domains', 'domains'], ['domain', 'domains']] as const) {
			const v = s[key];
			if (v) {
				for (const token of typeof v === 'string' ? [v] : Array.isArray(v) ? v : []) {
					add(token, kind);
				}
			}
		}
	} else if (stack) {
		for (const token of typeof stack === 'string' ? [stack] : stack as readonly string[]) {
			add(token, null);
		}
	}

	let web = false;
	for (const p of activePaths ?? []) {
		const info = vocab.extensions.get(extOf(p));
		if (info) {
			for (const l of info.languages) {
				langs.add(l);
			}
			web = web || info.web;
		}
	}

	if (mentions && text) {
		const t = asciiLower(text);
		for (const [src, dst] of vocab.mentionAliases) {
			if (t.includes(src)) {
				add(dst, vocab.languages.has(dst) ? 'languages' : 'frameworks');
			}
		}
		const re = /[a-z0-9][a-z0-9.+#-]*/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(t)) !== null) {
			const w = m[0].replace(/[.-]+$/, '');
			const hit = vocab.mentions.get(w);
			if (hit) {
				add(hit[1], hit[0] as 'languages' | 'frameworks' | 'domains');
			}
		}
	}

	let changed = true;
	while (changed) {
		changed = false;
		for (const token of [...langs, ...fws, ...doms]) {
			const imp = vocab.implies.get(token);
			if (!imp) {
				continue;
			}
			for (const [list, target] of [[imp.languages, langs], [imp.frameworks, fws], [imp.domains, doms]] as const) {
				for (const t of list) {
					if (!target.has(t)) {
						target.add(t);
						changed = true;
					}
				}
			}
		}
	}
	if (web || vocab.webPolicy.languages.some(l => langs.has(l))) {
		doms.add(vocab.webPolicy.domain);
	}
	return { languages: langs, frameworks: fws, domains: doms };
}

export function stackKey(st: ResolvedStack): string {
	return `${[...st.languages].sort().join(',')}|${[...st.frameworks].sort().join(',')}|${[...st.domains].sort().join(',')}`;
}

export function stackToApi(st: ResolvedStack): KnowledgeStack {
	return { languages: [...st.languages].sort(), frameworks: [...st.frameworks].sort(), domains: [...st.domains].sort() };
}

// ------------------------------------------------------------------------------------------------------------
// Detection from the workspace
// ------------------------------------------------------------------------------------------------------------

/** npm package -> framework token. Only tokens of the shared vocabulary survive the final filter. */
const NPM_FRAMEWORKS: Readonly<Record<string, string>> = {
	'react': 'react', 'react-dom': 'react', 'next': 'nextjs', 'vue': 'vue', 'nuxt': 'nuxt', '@angular/core': 'angular', 'svelte': 'svelte',
	'@sveltejs/kit': 'svelte', 'solid-js': 'solid', 'astro': 'astro', '@remix-run/react': 'remix', '@remix-run/node': 'remix',
	'express': 'express', '@nestjs/core': 'nestjs', 'jest': 'jest', 'vitest': 'vitest', 'cypress': 'cypress', 'playwright': 'playwright',
	'@playwright/test': 'playwright', 'prisma': 'prisma', '@prisma/client': 'prisma', 'tailwindcss': 'tailwind', 'vite': 'vite',
	'expo': 'expo', 'react-native': 'react-native', 'htmx.org': 'htmx', 'bootstrap': 'bootstrap', 'pg': 'postgres', 'postgres': 'postgres',
	'mysql': 'mysql', 'mysql2': 'mysql', 'redis': 'redis', 'ioredis': 'redis', 'sqlite3': 'sqlite', 'better-sqlite3': 'sqlite',
	'fastify': 'nodejs', 'koa': 'nodejs', '@hapi/hapi': 'nodejs',
};

/** Python distribution -> framework token. */
const PY_FRAMEWORKS: Readonly<Record<string, string>> = {
	'fastapi': 'fastapi', 'django': 'django', 'flask': 'flask', 'pydantic': 'pydantic', 'pytest': 'pytest', 'celery': 'celery',
	'sqlalchemy': 'sqlalchemy', 'psycopg2': 'postgres', 'psycopg2-binary': 'postgres', 'psycopg': 'postgres', 'asyncpg': 'postgres',
	'pymysql': 'mysql', 'mysqlclient': 'mysql', 'mysql-connector-python': 'mysql', 'redis': 'redis', 'aiosqlite': 'sqlite',
};

const SKIPPED_DIR = /(?:^|\/)(?:node_modules|\.git|vendor|dist|build|out|target|\.venv|venv|__pycache__|\.next|\.nuxt|coverage|\.tox)\//;

function basename(path: string): string {
	const p = normalizePath(path);
	return p.slice(p.lastIndexOf('/') + 1);
}

function parseJson(text: string): Record<string, unknown> | undefined {
	try {
		const value = JSON.parse(text);
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

function depNames(manifest: string): string[] {
	const out: string[] = [];
	for (const raw of manifest.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#') || line.startsWith('-')) {
			continue;
		}
		const m = /^["']?([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
		if (m) {
			out.push(m[1].toLowerCase().replace(/_/g, '-'));
		}
	}
	return out;
}

function pyprojectDeps(text: string): string[] {
	// PEP 621 `dependencies = [ "fastapi>=0.1", ... ]`, Poetry `[tool.poetry.dependencies]` tables, optional groups.
	const names: string[] = [];
	for (const m of text.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:[<>=!~\[;(][^"']*)?["']/g)) {
		names.push(m[1].toLowerCase().replace(/_/g, '-'));
	}
	let section = '';
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		const header = /^\[([^\]]+)\]$/.exec(line);
		if (header) {
			section = header[1];
			continue;
		}
		if (/dependencies/.test(section)) {
			const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line);
			if (m) {
				names.push(m[1].toLowerCase().replace(/_/g, '-'));
			}
		}
	}
	return names;
}

export interface DetectInput {
	/** Workspace-relative file paths (the repo map's file list). */
	files: readonly string[];
	/** Manifest contents keyed by workspace-relative path. */
	manifests?: Readonly<Record<string, string>>;
	/** Explicit settings: a non-empty list replaces what was detected for that dimension. */
	explicit?: Partial<KnowledgeStack>;
}

function fnv(text: string, seed = 2166136261): number {
	let h = seed >>> 0;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h;
}

/** Cheap signature of a workspace: sizes, manifests, explicit settings, and a hash of the file list. */
function signature(input: DetectInput): string {
	let fileHash = 2166136261;
	for (const f of input.files) {
		fileHash = fnv(f, fileHash);
	}
	const manifests = Object.entries(input.manifests ?? {}).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}:${v.length}:${fnv(v)}`);
	return `${input.files.length}|${fileHash}|${manifests.join(',')}|${JSON.stringify(input.explicit ?? {})}`;
}

export interface StackDetector {
	detect(input: DetectInput): KnowledgeStack;
	clear(): void;
}

/** A detector bound to a vocabulary, with a small cache keyed by the workspace signature. */
export function createStackDetector(vocab: CompiledVocab | undefined, cacheSize = 4): StackDetector {
	const cache = new Map<string, KnowledgeStack>();
	return {
		detect(input: DetectInput): KnowledgeStack {
			const key = signature(input);
			const hit = cache.get(key);
			if (hit) {
				cache.delete(key);
				cache.set(key, hit);
				return { languages: [...hit.languages], frameworks: [...hit.frameworks], domains: [...hit.domains] };
			}
			const stack = vocab ? detectStack(vocab, input) : { languages: [], frameworks: [], domains: [] };
			cache.set(key, stack);
			while (cache.size > cacheSize) {
				cache.delete(cache.keys().next().value as string);
			}
			return { languages: [...stack.languages], frameworks: [...stack.frameworks], domains: [...stack.domains] };
		},
		clear: () => cache.clear(),
	};
}

/** Detect the stack of a workspace (uncached). Never throws. */
export function detectStack(vocab: CompiledVocab, input: DetectInput): KnowledgeStack {
	const langs = new Set<string>();
	const fws = new Set<string>();
	const doms = new Set<string>();
	try {
		// 1. file extensions, with a share threshold so one stray script does not add a language
		const counts = new Map<string, number>();
		let webFiles = 0;
		let counted = 0;
		let workflows = false;
		for (const file of input.files) {
			const path = normalizePath(file);
			if (SKIPPED_DIR.test(`${path}`) || SKIPPED_DIR.test(`/${path}`)) {
				continue;
			}
			if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) {
				workflows = true;
			}
			const info = vocab.extensions.get(extOf(path));
			if (!info) {
				continue;
			}
			counted++;
			if (info.web) {
				webFiles++;
			}
			for (const l of info.languages) {
				counts.set(l, (counts.get(l) ?? 0) + 1);
			}
		}
		const strong = (count: number): boolean => count >= 5 || (counted > 0 && count / counted >= 0.05);
		for (const [l, count] of counts) {
			if (strong(count)) {
				langs.add(l);
			}
		}
		if (strong(webFiles)) {
			doms.add(vocab.webPolicy.domain);
		}
		if (workflows) {
			fws.add('github-actions');
		}

		// 2. manifests
		for (const [path, text] of Object.entries(input.manifests ?? {})) {
			const name = basename(path);
			const lower = name.toLowerCase();
			if (SKIPPED_DIR.test(`/${normalizePath(path)}`)) {
				continue;
			}
			if (lower === 'package.json') {
				langs.add('javascript');
				const json = parseJson(text);
				const deps = { ...(json?.dependencies as object ?? {}), ...(json?.devDependencies as object ?? {}), ...(json?.peerDependencies as object ?? {}) };
				for (const dep of Object.keys(deps)) {
					const fw = NPM_FRAMEWORKS[dep];
					if (fw) {
						fws.add(fw);
					}
					if (dep === 'typescript' || dep === 'ts-node' || dep === 'tsx') {
						langs.add('typescript');
					}
				}
			} else if (lower === 'tsconfig.json') {
				langs.add('typescript');
			} else if (lower === 'pyproject.toml' || lower === 'setup.py' || lower === 'setup.cfg' || lower === 'pipfile' || /^requirements.*\.(txt|in)$/.test(lower)) {
				langs.add('python');
				const names = lower === 'pyproject.toml' || lower === 'setup.py' || lower === 'setup.cfg' || lower === 'pipfile' ? pyprojectDeps(text) : depNames(text);
				for (const dep of names) {
					const fw = PY_FRAMEWORKS[dep];
					if (fw) {
						fws.add(fw);
					}
				}
			} else if (lower === 'go.mod') {
				langs.add('go');
			} else if (lower === 'cargo.toml') {
				langs.add('rust');
			} else if (lower === 'pom.xml' || lower === 'build.gradle' || lower === 'build.gradle.kts' || lower === 'settings.gradle' || lower === 'settings.gradle.kts') {
				langs.add('java');
				if (lower.endsWith('.kts') || /kotlin/i.test(text)) {
					langs.add('kotlin');
				}
				if (/spring-boot|org\.springframework/i.test(text)) {
					fws.add('spring');
				}
				if (/hibernate/i.test(text)) {
					fws.add('hibernate');
				}
				if (/junit/i.test(text)) {
					fws.add('junit');
				}
			} else if (lower === 'composer.json') {
				langs.add('php');
				if (/"laravel\/framework"/.test(text)) {
					fws.add('laravel');
				}
			} else if (lower === 'gemfile') {
				langs.add('ruby');
				if (/^\s*gem\s+["']rails["']/m.test(text)) {
					fws.add('rails');
				}
			} else if (lower === 'package.swift') {
				langs.add('swift');
			} else if (lower.endsWith('.csproj') || lower.endsWith('.sln')) {
				langs.add('csharp');
			}
		}
	} catch {
		// Detection is best effort: whatever was found so far stands.
	}
	// 3. explicit settings replace the dimension they list
	const explicit = input.explicit ?? {};
	if (explicit.languages?.length) {
		langs.clear();
		explicit.languages.forEach(t => langs.add(t));
	}
	if (explicit.frameworks?.length) {
		fws.clear();
		explicit.frameworks.forEach(t => fws.add(t));
	}
	if (explicit.domains?.length) {
		doms.clear();
		explicit.domains.forEach(t => doms.add(t));
	}
	// 4. vocabulary only: aliases, implications (framework -> language, UI frameworks -> web) and the web policy
	const resolved = resolveStack(vocab, {
		languages: [...langs], frameworks: [...fws], domains: [...doms],
	}, [], '', false);
	return {
		languages: [...resolved.languages].filter(t => vocab.languages.has(t)).sort(),
		frameworks: [...resolved.frameworks].filter(t => vocab.frameworks.has(t)).sort(),
		domains: [...resolved.domains].filter(t => vocab.domains.has(t)).sort(),
	};
}
