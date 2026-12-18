/**
 * Import alias / package-root resolution for TS path mappings and Python packages.
 */

import path from 'node:path';

export interface PathAlias {
	/** Glob-like prefix ending with * or exact module id. */
	pattern: string;
	targets: string[];
	/** Directory the alias applies under, for a nested tsconfig or a workspace package. Empty means everywhere. */
	scope?: string;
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
export function parseTsconfigPaths(content: string, configDir = '.', scope = ''): AliasResolver {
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
				...(scope ? { scope } : {}),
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
		const fromAlias = resolveTsAlias(fromPath.replace(/\\/g, '/'), specifier, knownPaths, aliases);
		if (fromAlias) {
			return fromAlias;
		}
		const fromPy = resolvePythonModule(specifier, knownPaths, aliases.pythonRoots);
		if (fromPy) {
			return fromPy;
		}
		const fromJvm = resolveJvmImport(fromPath, specifier, knownPaths);
		if (fromJvm) {
			return fromJvm;
		}
	}
	return '';
}

/**
 * Alias entries for the packages of a monorepo, so `import x from '@acme/ui'` and `@acme/ui/button` land on the
 * sibling package's source. Source entries are tried before the built entry a manifest usually names.
 */
export function workspacePackageAliases(packages: ReadonlyArray<{ dir: string; name: string; entry: string }>): PathAlias[] {
	const out: PathAlias[] = [];
	for (const pkg of packages) {
		const dir = normalize(pkg.dir) || '.';
		const join = (rel: string) => normalize(dir === '.' ? rel : `${dir}/${rel}`);
		const targets = [
			join('src/index'),
			join('index'),
			...(pkg.entry ? [join(pkg.entry.replace(/^\.\//, '').replace(/\.[cm]?[jt]sx?$/, ''))] : []),
		];
		out.push({ pattern: pkg.name, targets });
		out.push({ pattern: `${pkg.name}/*`, targets: [join('src/*'), join('*')] });
	}
	return out;
}

const JVM_EXTENSIONS = ['.java', '.kt', '.kts', '.scala', '.groovy'];
const jvmIndexCache = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();

function jvmIndex(knownPaths: ReadonlySet<string>): Map<string, string[]> {
	let index = jvmIndexCache.get(knownPaths);
	if (!index) {
		index = new Map();
		for (const filePath of knownPaths) {
			const ext = JVM_EXTENSIONS.find(item => filePath.endsWith(item));
			if (!ext) {
				continue;
			}
			const base = filePath.slice(filePath.lastIndexOf('/') + 1, -ext.length);
			const list = index.get(base) ?? [];
			list.push(filePath);
			index.set(base, list);
		}
		jvmIndexCache.set(knownPaths, index);
	}
	return index;
}

/**
 * Java, Kotlin and Scala imports name a package and a class, and the package is a directory chain that need not start
 * at the repository root (`src/main/java/com/acme/Foo.java`). Static and member imports are trimmed until a class file matches.
 * A wildcard import resolves to the file in the importing package's own directory when there is no better answer.
 */
export function resolveJvmImport(fromPath: string, specifier: string, knownPaths: ReadonlySet<string> | undefined): string {
	if (!knownPaths || !/^[A-Za-z_][\w.`$]*(?:\.\*)?$/.test(specifier) || !specifier.includes('.')) {
		return '';
	}
	const fromExt = JVM_EXTENSIONS.find(item => fromPath.endsWith(item));
	if (!fromExt) {
		return '';
	}
	const parts = specifier.replace(/`/g, '').replace(/\.\*$/, '').split('.');
	const index = jvmIndex(knownPaths);
	for (let end = parts.length; end >= 2; end--) {
		const candidate = parts.slice(0, end);
		const rel = candidate.join('/');
		for (const file of index.get(candidate[end - 1]) ?? []) {
			const stripped = file.slice(0, file.lastIndexOf('.'));
			if (stripped === rel || stripped.endsWith(`/${rel}`)) {
				return file;
			}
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
	fromPath: string,
	specifier: string,
	knownPaths: ReadonlySet<string> | undefined,
	aliases: AliasResolver,
): string {
	// A scoped alias (nested tsconfig, workspace package) only applies under its own directory; the nearest scope wins.
	const applicable = aliases.aliases
		.filter(alias => !alias.scope || fromPath.startsWith(`${alias.scope}/`))
		.sort((a, b) => (b.scope?.length ?? 0) - (a.scope?.length ?? 0));
	for (const alias of applicable) {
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
