/**
 * Import alias / package-root resolution for TS path mappings and Python packages.
 */

import path from 'node:path';

export interface PathAlias {
	/** Glob-like prefix ending with * or exact module id. */
	pattern: string;
	targets: string[];
}

export interface AliasResolver {
	baseUrl: string;
	aliases: PathAlias[];
	/** Workspace-relative Python package roots (dirs with __init__.py or top packages). */
	pythonRoots: string[];
}

export function emptyAliasResolver(): AliasResolver {
	return { baseUrl: '.', aliases: [], pythonRoots: [] };
}

/** Parse tsconfig/jsconfig `compilerOptions.paths` + baseUrl. */
export function parseTsconfigPaths(content: string, configDir = '.'): AliasResolver {
	const resolver = emptyAliasResolver();
	try {
		const parsed = JSON.parse(stripJsonComments(content)) as {
			compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
		};
		const options = parsed.compilerOptions ?? {};
		resolver.baseUrl = normalize(path.posix.join(configDir.replace(/\\/g, '/'), options.baseUrl || '.'));
		const paths = options.paths ?? {};
		for (const [pattern, targets] of Object.entries(paths)) {
			if (!Array.isArray(targets) || targets.length === 0) {
				continue;
			}
			resolver.aliases.push({
				pattern,
				targets: targets.map(target => normalize(path.posix.join(resolver.baseUrl, target))),
			});
		}
	} catch {
		// invalid json
	}
	return resolver;
}

/** Infer Python roots from known workspace paths (package dirs). */
export function inferPythonRoots(knownPaths: ReadonlySet<string>): string[] {
	const roots = new Set<string>();
	for (const filePath of knownPaths) {
		const normalized = filePath.replace(/\\/g, '/');
		if (!normalized.endsWith('.py')) {
			continue;
		}
		const parts = normalized.split('/');
		if (normalized.endsWith('/__init__.py') || parts.at(-1) === '__init__.py') {
			const pkgDir = parts.slice(0, -1).join('/');
			if (pkgDir) {
				roots.add(pkgDir);
				roots.add(parts[0]);
			}
		}
		if (parts.length >= 2 && (parts[0] === 'src' || parts[0] === 'lib' || parts[0] === 'app')) {
			roots.add(parts[0]);
		}
	}
	return [...roots].sort((a, b) => a.localeCompare(b)).slice(0, 40);
}

export function resolveWithAliases(
	fromPath: string,
	specifier: string,
	knownPaths: ReadonlySet<string> | undefined,
	aliases?: AliasResolver,
): string {
	const relative = resolveRelative(fromPath, specifier, knownPaths);
	if (relative) {
		return relative;
	}
	if (!aliases) {
		return '';
	}
	if (specifier.includes('.') === false || !specifier.startsWith('.')) {
		const fromAlias = resolveTsAlias(specifier, knownPaths, aliases);
		if (fromAlias) {
			return fromAlias;
		}
		const fromPy = resolvePythonModule(specifier, knownPaths, aliases.pythonRoots);
		if (fromPy) {
			return fromPy;
		}
	}
	return '';
}

function resolveRelative(
	fromPath: string,
	specifier: string,
	knownPaths?: ReadonlySet<string>,
): string {
	if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
		return '';
	}
	const dir = path.posix.dirname(fromPath.replace(/\\/g, '/'));
	const candidate = normalize(path.posix.join(dir, specifier));
	return pickExisting(candidate, knownPaths) || candidate;
}

function resolveTsAlias(
	specifier: string,
	knownPaths: ReadonlySet<string> | undefined,
	aliases: AliasResolver,
): string {
	for (const alias of aliases.aliases) {
		const mapped = applyAlias(alias.pattern, alias.targets, specifier);
		if (!mapped) {
			continue;
		}
		for (const target of mapped) {
			const hit = pickExisting(target, knownPaths);
			if (hit) {
				return hit;
			}
		}
		if (mapped[0]) {
			return mapped[0];
		}
	}
	if (aliases.baseUrl && aliases.baseUrl !== '.') {
		const fromBase = pickExisting(normalize(path.posix.join(aliases.baseUrl, specifier)), knownPaths);
		if (fromBase) {
			return fromBase;
		}
	}
	return '';
}

function resolvePythonModule(
	specifier: string,
	knownPaths: ReadonlySet<string> | undefined,
	roots: readonly string[],
): string {
	const parts = specifier.split('.').filter(Boolean);
	if (parts.length === 0) {
		return '';
	}
	const rel = parts.join('/');
	const guesses = [
		`${rel}.py`,
		`${rel}/__init__.py`,
		...roots.flatMap(root => [`${root}/${rel}.py`, `${root}/${rel}/__init__.py`]),
	];
	for (const guess of guesses) {
		const hit = pickExisting(normalize(guess), knownPaths);
		if (hit) {
			return hit;
		}
	}
	return '';
}

function applyAlias(pattern: string, targets: string[], specifier: string): string[] | undefined {
	if (pattern.endsWith('/*')) {
		const prefix = pattern.slice(0, -1); // keep trailing path start without *
		const bare = pattern.slice(0, -2);
		if (specifier === bare || specifier.startsWith(prefix) || specifier.startsWith(`${bare}/`)) {
			const rest = specifier === bare ? '' : specifier.slice(bare.length).replace(/^\//, '');
			return targets.map(target => {
				if (target.endsWith('/*')) {
					const base = target.slice(0, -1);
					return normalize(`${base}${rest}`);
				}
				return normalize(rest ? `${target.replace(/\/\*$/, '')}/${rest}` : target.replace(/\/\*$/, ''));
			});
		}
		return undefined;
	}
	if (specifier === pattern) {
		return targets.map(normalize);
	}
	return undefined;
}

function pickExisting(candidate: string, knownPaths?: ReadonlySet<string>): string {
	const guesses = [
		candidate,
		`${candidate}.ts`,
		`${candidate}.tsx`,
		`${candidate}.js`,
		`${candidate}.jsx`,
		`${candidate}.mjs`,
		`${candidate}.cjs`,
		`${candidate}.py`,
		`${candidate}/index.ts`,
		`${candidate}/index.js`,
		`${candidate}/index.tsx`,
		`${candidate}/__init__.py`,
		`${candidate}/+page.svelte`,
		`${candidate}/+server.ts`,
	].map(normalize);
	if (!knownPaths) {
		return guesses[0] ?? candidate;
	}
	for (const guess of guesses) {
		if (knownPaths.has(guess)) {
			return guess;
		}
	}
	return '';
}

function normalize(filePath: string): string {
	return filePath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
}

function stripJsonComments(text: string): string {
	return text
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
}
