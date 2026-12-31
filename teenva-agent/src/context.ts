import type { GlobRule, Skill } from './types.ts';
import { shouldExcludePath, type IgnoreSet } from './code-index/ignore.ts';
import { isConfigPath } from './code-index/intelligence.ts';
import { pickArchitectureSummary } from './code-index/architecture-summary.ts';
import { patternLinesFromPaths } from './code-index/patterns.ts';

const MAP_CAP = 16_000;
const TREE_LINE_CAP = 220;
const TREE_MAX_DEPTH = 6;
const README_LINES = 40;
const AGENTS_EXCERPT_LINES = 40;
const RULE_CAP = 4_000;
const RULES_TOTAL_CAP = 16_000;
/** A cut rule shorter than this says nothing useful, so it is left out. */
const MIN_RULE_ROOM = 200;
const SKILL_BODY_CAP = 24_000;
const DESCRIPTION_CAP = 240;

const NOTABLE_FILES = new Set([
	'package.json',
	'cargo.toml',
	'go.mod',
	'pyproject.toml',
	'readme.md',
	'agents.md',
	'tsconfig.json',
	'jsconfig.json',
	'dockerfile',
	'docker-compose.yml',
	'docker-compose.yaml',
	'makefile',
]);

const LOCKFILES = new Set([
	'package-lock.json',
	'yarn.lock',
	'pnpm-lock.yaml',
	'bun.lock',
	'cargo.lock',
	'go.sum',
	'composer.lock',
	'gemfile.lock',
	'poetry.lock',
]);

const LANGUAGE_BY_EXT: Record<string, string> = {
	'.ts': 'TypeScript',
	'.tsx': 'TypeScript',
	'.js': 'JavaScript',
	'.jsx': 'JavaScript',
	'.mjs': 'JavaScript',
	'.cjs': 'JavaScript',
	'.py': 'Python',
	'.go': 'Go',
	'.rs': 'Rust',
	'.java': 'Java',
	'.kt': 'Kotlin',
	'.swift': 'Swift',
	'.rb': 'Ruby',
	'.php': 'PHP',
	'.cs': 'C#',
	'.cpp': 'C++',
	'.c': 'C',
	'.h': 'C/C++',
	'.json': 'JSON',
	'.md': 'Markdown',
	'.yml': 'YAML',
	'.yaml': 'YAML',
	'.html': 'HTML',
	'.css': 'CSS',
	'.scss': 'CSS',
	'.sql': 'SQL',
	'.sh': 'Shell',
	'.svelte': 'Svelte',
	'.vue': 'Vue',
};

/** Architecture derived from the import graph of the code index. Takes precedence over folder-name guesses. */
export interface GraphArchitecture {
	modules: Array<{ name: string; fileCount: number }>;
	moduleEdges: Array<{ from: string; to: string; count: number }>;
	layers?: string[];
	entrypoints: string[];
	hubs: Array<{ path: string; importers: number }>;
	cycles: string[][];
	/** Dominant patterns and conventions, at most 3 short lines with evidence counts (`code-index/patterns.ts`). */
	patterns?: string[];
	/** Prose from the Teenva backend. When absent the map gets a locally derived summary instead. */
	summary?: string;
}

/** How much of the workspace the scan covered, so a capped scan is never mistaken for the whole repository. */
export interface ScanCoverage {
	/** Files the workspace search found, before the cap. */
	found: number;
	/** Files kept for indexing. */
	indexed: number;
	cap: number;
	truncated: boolean;
}

export interface WorkspaceListing {
	directories: string[];
	/** Workspace-relative file paths. Lockfile bodies must not be included. */
	files: string[];
	manifests: Array<{ path: string; content: string }>;
	readme?: string;
	/** Root AGENTS.md, capped by the caller. Nested files are passed separately as rules. */
	agentsExcerpt?: string;
	lockfiles: string[];
	/** Optional ignore rules (.gitignore / .teenvaignore). */
	ignore?: IgnoreSet;
	/** Env/config key names only (never secret values). */
	configKeys?: string[];
	/** Short architecture notes from the host (layers, entrypoints). */
	architectureNotes?: string[];
	graph?: GraphArchitecture;
	scan?: ScanCoverage;
	/** Sort files, lockfiles and manifests, so the map does not depend on the order of the scan. */
	stableOrder?: boolean;
	/** Editor coding-agent map: a short outline instead of the full file tree. */
	compactOutline?: boolean;
}

/** About 1,500 tokens of outline. */
const OUTLINE_CAP = 5_250;

/** Fixed order for paths, the same on every machine. */
export function comparePaths(a: string, b: string): number {
	const left = a.toLowerCase();
	const right = b.toLowerCase();
	if (left !== right) {
		return left < right ? -1 : 1;
	}
	return a === b ? 0 : a < b ? -1 : 1;
}

/** Shallow paths first, then by name. For lists that are cut off, so root files stay in. */
export function comparePathsByDepth(a: string, b: string): number {
	return a.split('/').length - b.split('/').length || comparePaths(a, b);
}

export interface ContextSource {
	/** Display path. User rules use `~/.teenva/rules.md`. */
	path: string;
	content: string;
	role: 'user-rule' | 'project-rule' | 'agents' | 'skill';
}

export interface TeenvaContext {
	repoMap: string;
	rules: string[];
	skills: Skill[];
	globRules: GlobRule[];
}

/**
 * `attached` holds the source paths of rule files the caller already puts elsewhere in the same prompt. They are
 * left out of `rules`. The AGENTS.md excerpt stays in the map only when the prompt has no other copy of that file.
 */
export function assembleContext(listing: WorkspaceListing, sources: ContextSource[], attached: ReadonlySet<string> = new Set()): TeenvaContext {
	const rules: string[] = [];
	const skills: Skill[] = [];
	const globRules: GlobRule[] = [];
	const ordered = [...sources].sort((a, b) => sourceRank(a) - sourceRank(b) || a.path.localeCompare(b.path));
	for (const source of ordered) {
		if (source.role !== 'skill' && attached.has(source.path)) {
			continue;
		}
		const forced = source.role === 'agents' ? agentsForce(source.path) : undefined;
		const classified = classifyInstruction(source.path, source.content, source.role === 'skill' ? 'skill' : 'rule', forced);
		if (classified.kind === 'rule') {
			rules.push(classified.text);
		} else if (classified.kind === 'glob') {
			globRules.push(classified.rule);
		} else {
			skills.push(classified.skill);
		}
	}
	const keptRules = capRules(rules);
	const hasAgents = attached.has('AGENTS.md') || keptRules.some(rule => rule.startsWith(formatRule('AGENTS.md', '')));
	return {
		repoMap: buildRepoMap(hasAgents ? { ...listing, agentsExcerpt: undefined } : listing),
		rules: keptRules,
		skills,
		globRules,
	};
}

/** Top folders, apps and entry points. About 1,500 tokens. */
export function buildCompactOutline(listing: WorkspaceListing): string {
	const files = listing.files
		.map(file => file.replace(/\\/g, '/'))
		.filter(file => file.length > 0 && !shouldExcludePath(file, listing.ignore));
	const folders = new Map<string, number>();
	for (const file of files) {
		const top = file.includes('/') ? file.slice(0, file.indexOf('/')) : '.';
		folders.set(top, (folders.get(top) ?? 0) + 1);
	}
	const ranked = [...folders].sort((a, b) => b[1] - a[1] || comparePaths(a[0], b[0]));
	const entry = files.filter(file => /(?:^|\/)(?:main|index|app|server|manage|artisan)\.(?:tsx?|jsx?|py|php|go|rs)$/i.test(file) || /(?:^|\/)(?:package\.json|composer\.json|go\.mod|Cargo\.toml|pyproject\.toml)$/.test(file)).sort(comparePaths).slice(0, 24);
	const lines = [
		'Workspace outline. Noise directories, binaries, and ignore rules are omitted.',
		`Scanned ${files.length} files.`,
		...(listing.scan?.truncated
			? [`PARTIAL SCAN: the workspace has at least ${listing.scan.found} matching files and only ${listing.scan.indexed} are indexed (cap ${listing.scan.cap}). Files outside the index exist; use list_dir and grep to reach them.`]
			: []),
		'',
		'Top folders:',
		...ranked.slice(0, 40).map(([name, count]) => `- ${name}: ${count} files`),
	];
	if (entry.length > 0) {
		lines.push('', 'Entry points and apps:', ...entry.map(file => `- ${file}`));
	}
	const languages = languageCounts(files, listing.ignore);
	if (languages.length > 0) {
		lines.push('', 'Languages by file count:', ...languages.slice(0, 8).map(([language, count]) => `- ${language}: ${count}`));
	}
	const architecture = architectureSection([...files].sort(comparePathsByDepth), listing.architectureNotes, listing.graph);
	if (architecture.length > 0) {
		lines.push('', 'Architecture:', ...architecture.slice(0, 12));
	}
	if (listing.manifests.length > 0) {
		const manifests = (listing.stableOrder ? [...listing.manifests].sort((a, b) => comparePathsByDepth(a.path, b.path)) : listing.manifests)
			.filter(manifest => !shouldExcludePath(manifest.path, listing.ignore))
			.slice(0, 12)
			.map(summarizeManifest)
			.filter((note): note is string => note !== undefined);
		if (manifests.length > 0) {
			lines.push('', 'Manifests:', ...manifests);
		}
	}
	const agents = firstLines(listing.agentsExcerpt ?? '', AGENTS_EXCERPT_LINES);
	if (agents) {
		lines.push('', 'AGENTS.md (excerpt; read the file for the full rules):', agents);
	}
	const text = lines.join('\n');
	return text.length > OUTLINE_CAP ? `${text.slice(0, OUTLINE_CAP - 1)}…` : text;
}

export function buildRepoMap(listing: WorkspaceListing): string {
	if (listing.compactOutline) {
		return buildCompactOutline(listing);
	}
	const files = listing.files
		.map(file => file.replace(/\\/g, '/'))
		.filter(file => file.length > 0 && !shouldExcludePath(file, listing.ignore));
	const stable = listing.stableOrder === true;
	if (stable) {
		files.sort(comparePaths);
	}
	const tree = buildFileTree(files, stable);
	const folderCount = countDirectories(tree);
	const lines: string[] = [
		'Workspace layout (full scan). Noise directories, binaries, and ignore rules are omitted.',
		`Scanned ${files.length} files across ${folderCount} folders.`,
		...(listing.scan?.truncated
			? [`PARTIAL SCAN: the workspace has at least ${listing.scan.found} matching files and only ${listing.scan.indexed} are indexed (cap ${listing.scan.cap}). Files outside the index exist; use list_dir and grep to reach them.`]
			: []),
		'',
		'Tree:',
	];
	const treeLines = formatFileTree(tree, TREE_LINE_CAP, TREE_MAX_DEPTH);
	if (treeLines.length === 0) {
		lines.push('(empty workspace)');
	} else {
		lines.push(...treeLines);
	}

	const shallowFirst = stable ? [...files].sort(comparePathsByDepth) : files;
	const architecture = architectureSection(shallowFirst, listing.architectureNotes, listing.graph);
	if (architecture.length > 0) {
		lines.push('', 'Architecture:');
		lines.push(...architecture);
	}

	const languages = languageCounts(files, listing.ignore);
	if (languages.length > 0) {
		lines.push('', 'Languages by file count:');
		for (const [language, count] of languages) {
			lines.push(`- ${language}: ${count}`);
		}
	}

	if (listing.lockfiles.length > 0) {
		lines.push('', `Lockfiles (names only): ${(stable ? [...listing.lockfiles].sort(comparePaths) : listing.lockfiles).join(', ')}`);
	}

	const configFiles = configFileList(files, stable);
	if (configFiles.length > 0 || (listing.configKeys?.length ?? 0) > 0) {
		lines.push('', 'Config / env awareness:');
		if (configFiles.length > 0) {
			lines.push(`- Files: ${configFiles.join(', ')}`);
		}
		if (listing.configKeys && listing.configKeys.length > 0) {
			lines.push(`- Env keys (names only): ${listing.configKeys.slice(0, 40).join(', ')}`);
		}
	}

	const manifests = stable ? [...listing.manifests].sort((a, b) => comparePathsByDepth(a.path, b.path)) : listing.manifests;
	const manifestNotes = manifests
		.filter(manifest => !shouldExcludePath(manifest.path, listing.ignore))
		.slice(0, 40)
		.map(summarizeManifest)
		.filter((note): note is string => note !== undefined);
	if (manifestNotes.length > 0) {
		lines.push('', 'Manifests:');
		lines.push(...manifestNotes);
	}

	const readme = firstLines(listing.readme ?? '', README_LINES);
	if (readme) {
		lines.push('', 'README (first screen):', readme);
	}
	const agents = firstLines(listing.agentsExcerpt ?? '', AGENTS_EXCERPT_LINES);
	if (agents) {
		lines.push('', 'AGENTS.md (excerpt; read the file for the full rules):', agents);
	}

	const map = lines.join('\n');
	if (map.length <= MAP_CAP) {
		return map;
	}
	return `${map.slice(0, MAP_CAP)}\n…[repository map truncated]`;
}

function configFileList(files: readonly string[], stable: boolean): string[] {
	const found = files.filter(file => isConfigPath(file));
	return (stable ? found.sort(comparePathsByDepth) : found).slice(0, 30);
}

function graphArchitectureLines(graph: GraphArchitecture): string[] {
	const lines: string[] = [];
	const summary = pickArchitectureSummary(graph, graph.summary);
	if (summary.text) {
		lines.push(`- Summary${summary.source === 'server' ? '' : ' (derived from the import graph)'}: ${summary.text}`);
	}
	const modules = graph.modules.filter(module => module.name !== '(root)').slice(0, 10);
	if (modules.length > 0) {
		const outgoing = new Map<string, string[]>();
		for (const edge of graph.moduleEdges) {
			outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), `${edge.to} (${edge.count})`]);
		}
		lines.push('- Modules (clustered by imports; "→" lists what each imports):');
		for (const module of modules) {
			const deps = (outgoing.get(module.name) ?? []).slice(0, 4);
			lines.push(`  - ${module.name}/ — ${module.fileCount} files${deps.length > 0 ? ` → ${deps.join(', ')}` : ''}`);
		}
	}
	if (graph.layers && graph.layers.length > 0) {
		lines.push(`- Layers (top depends on the ones below): ${graph.layers.slice(0, 8).join(' > ')}`);
	}
	if (graph.entrypoints.length > 0) {
		lines.push(`- Entrypoints: ${graph.entrypoints.slice(0, 10).join(', ')}`);
	}
	if (graph.hubs.length > 0) {
		lines.push(`- Hub files (most imported): ${graph.hubs.slice(0, 8).map(hub => `${hub.path} (${hub.importers})`).join(', ')}`);
	}
	for (const cycle of graph.cycles.slice(0, 3)) {
		lines.push(`- Circular imports: ${cycle.slice(0, 6).join(' → ')}${cycle.length > 6 ? ' → …' : ''}`);
	}
	return lines;
}

function architectureSection(files: string[], notes?: string[], graph?: GraphArchitecture): string[] {
	const lines: string[] = [];
	if (notes && notes.length > 0) {
		lines.push(...notes.slice(0, 12).map(note => `- ${note}`));
	}
	if (graph && graph.modules.length > 0) {
		lines.push(...graphArchitectureLines(graph));
		return [...lines.slice(0, 34), ...patternBlock(graph.patterns ?? patternLinesFromPaths(files))];
	}
	const top = new Map<string, number>();
	for (const file of files) {
		const part = file.split('/')[0];
		if (!part || !file.includes('/')) {
			continue;
		}
		top.set(part, (top.get(part) ?? 0) + 1);
	}
	const layers = [...top.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, 12)
		.map(([name, count]) => `- ${name}/ — ${folderRole(name)} (${count} files)`);
	for (const layer of layers) {
		if (!lines.includes(layer)) {
			lines.push(layer);
		}
	}
	const entrypoints = files.filter(file => {
		const base = baseName(file).toLowerCase();
		return base === 'main.ts' || base === 'main.py' || base === 'main.go' || base === 'index.ts' || base === 'index.js'
			|| base === 'app.ts' || base === 'app.py' || base === 'server.ts' || base === '+layout.svelte' || base === 'manage.py';
	}).slice(0, 12);
	if (entrypoints.length > 0) {
		lines.push(`- Entrypoints: ${entrypoints.join(', ')}`);
	}
	return [...lines.slice(0, 20), ...patternBlock(graph?.patterns ?? patternLinesFromPaths(files))];
}

/** At most 3 pattern/convention lines, after the capped architecture lines so they are never cut off. */
function patternBlock(lines: readonly string[]): string[] {
	return lines.slice(0, 3).map(line => `- ${line}`);
}

interface FileTreeNode {
	dirs: Map<string, FileTreeNode>;
	files: string[];
	stable?: boolean;
}

function buildFileTree(files: string[], stable = false): FileTreeNode {
	const root: FileTreeNode = { dirs: new Map(), files: [], stable };
	for (const file of files) {
		const parts = file.split('/').filter(Boolean);
		if (parts.length === 0) {
			continue;
		}
		let node = root;
		for (let index = 0; index < parts.length - 1; index++) {
			const part = parts[index];
			let child = node.dirs.get(part);
			if (!child) {
				child = { dirs: new Map(), files: [], stable };
				node.dirs.set(part, child);
			}
			node = child;
		}
		const base = parts[parts.length - 1];
		if (base && !node.files.includes(base)) {
			node.files.push(base);
		}
	}
	return root;
}

function countDirectories(node: FileTreeNode): number {
	let total = node.dirs.size;
	for (const child of node.dirs.values()) {
		total += countDirectories(child);
	}
	return total;
}

function countFiles(node: FileTreeNode): number {
	let total = node.files.length;
	for (const child of node.dirs.values()) {
		total += countFiles(child);
	}
	return total;
}

function formatFileTree(root: FileTreeNode, lineCap: number, maxDepth: number): string[] {
	const lines: string[] = [];
	const entries = sortedTreeEntries(root);
	for (let index = 0; index < entries.length; index++) {
		if (lines.length >= lineCap) {
			lines.push('…');
			break;
		}
		const entry = entries[index];
		const isLast = index === entries.length - 1;
		appendTreeEntry(lines, entry, '', isLast, 1, lineCap, maxDepth);
	}
	return lines;
}

type TreeEntry =
	| { kind: 'dir'; name: string; node: FileTreeNode }
	| { kind: 'file'; name: string };

function sortedTreeEntries(node: FileTreeNode): TreeEntry[] {
	const dirs = [...node.dirs.entries()]
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(([name, child]) => ({ kind: 'dir' as const, name, node: child }));
	const files = chooseVisibleFiles(node.files, node.stable)
		.sort((a, b) => a.localeCompare(b))
		.map(name => ({ kind: 'file' as const, name }));
	return [...dirs, ...files];
}

function chooseVisibleFiles(listed: string[], stable = false): string[] {
	const files = stable ? [...listed].sort(comparePaths) : listed;
	const notable = files.filter(name => NOTABLE_FILES.has(name.toLowerCase()));
	if (files.length <= 8) {
		return files;
	}
	if (notable.length > 0) {
		return notable.slice(0, 8);
	}
	return files.slice(0, 6);
}

function appendTreeEntry(
	lines: string[],
	entry: TreeEntry,
	prefix: string,
	isLast: boolean,
	depth: number,
	lineCap: number,
	maxDepth: number,
): void {
	if (lines.length >= lineCap) {
		return;
	}
	const branch = isLast ? '└── ' : '├── ';
	if (entry.kind === 'file') {
		lines.push(`${prefix}${branch}${entry.name}`);
		return;
	}
	const total = countFiles(entry.node);
	const role = depth === 1 ? ` — ${folderRole(entry.name)}` : '';
	const countLabel = total > 0 ? ` (${total} file${total === 1 ? '' : 's'})` : '';
	lines.push(`${prefix}${branch}${entry.name}/${role}${countLabel}`);
	const childPrefix = `${prefix}${isLast ? '    ' : '│   '}`;
	const children = sortedTreeEntries(entry.node);
	const deepen = depth < maxDepth && total > 0 && (depth < 3 || total <= 80 || children.some(child => child.kind === 'dir'));
	if (!deepen) {
		if (total > entry.node.files.length && lines.length < lineCap) {
			lines.push(`${childPrefix}…`);
		}
		return;
	}
	for (let index = 0; index < children.length; index++) {
		if (lines.length >= lineCap) {
			lines.push(`${childPrefix}…`);
			return;
		}
		appendTreeEntry(lines, children[index], childPrefix, index === children.length - 1, depth + 1, lineCap, maxDepth);
	}
}

export function globMatches(pattern: string, filePath: string): boolean {
	const normalizedPattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '').trim();
	const normalizedPath = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
	if (!normalizedPattern || !normalizedPath) {
		return false;
	}
	const expressions = normalizedPattern.includes('/')
		? [globToRegExp(normalizedPattern)]
		: [globToRegExp(normalizedPattern), globToRegExp(`**/${normalizedPattern}`)];
	return expressions.some(expression => expression.test(normalizedPath) || expression.test(baseName(normalizedPath)));
}

export function matchingGlobRules(paths: string[], rules: GlobRule[], workspaceRoot: string): string {
	const relativePaths = paths.map(filePath => toWorkspaceRelative(workspaceRoot, filePath)).filter(filePath => filePath.length > 0);
	const blocks: string[] = [];
	for (const rule of rules) {
		const hit = relativePaths.some(filePath => rule.globs.some(pattern => globMatches(pattern, filePath)));
		if (!hit) {
			continue;
		}
		blocks.push(`## ${rule.source}\n\n${rule.body}`);
	}
	if (blocks.length === 0) {
		return '';
	}
	return `\n\n# Rules for this path\n\n${blocks.join('\n\n')}`;
}

function classifyInstruction(
	source: string,
	content: string,
	role: 'rule' | 'skill',
	force?: { apply: 'always' } | { apply: 'globs'; globs: string[] },
): { kind: 'rule'; text: string } | { kind: 'glob'; rule: GlobRule } | { kind: 'skill'; skill: Skill } {
	const { data, body, hasFrontMatter } = splitFrontMatter(content);
	const text = cap(body.trim() || content.trim(), role === 'skill' ? SKILL_BODY_CAP : RULE_CAP);
	const description = cap(stringField(data, 'description') || firstLines(text, 2), DESCRIPTION_CAP);
	const name = stringField(data, 'name') || instructionName(source);
	const manual = force === undefined && (boolField(data, 'disable-model-invocation') || stringField(data, 'apply') === 'manual');
	if (role === 'skill' || stringField(data, 'apply') === 'auto' || stringField(data, 'apply') === 'manual' || manual) {
		if (role === 'rule' && applyOf(source, data, force, hasFrontMatter) === 'always') {
			return { kind: 'rule', text: formatRule(source, text) };
		}
		if (role === 'rule' && applyOf(source, data, force, hasFrontMatter) === 'globs') {
			return { kind: 'glob', rule: { source, globs: globsOf(data, force), body: text } };
		}
		return { kind: 'skill', skill: toSkill(source, name, description, text, manual || stringField(data, 'apply') === 'manual') };
	}
	const apply = applyOf(source, data, force, hasFrontMatter);
	if (apply === 'globs') {
		return { kind: 'glob', rule: { source, globs: globsOf(data, force), body: text } };
	}
	if (apply === 'auto') {
		return { kind: 'skill', skill: toSkill(source, name, description, text, false) };
	}
	return { kind: 'rule', text: formatRule(source, text) };
}

function applyOf(source: string, data: Record<string, string | boolean | string[]>, force: { apply: 'always' } | { apply: 'globs'; globs: string[] } | undefined, hasFrontMatter: boolean): 'always' | 'auto' | 'globs' {
	if (force?.apply === 'always') {
		return 'always';
	}
	if (force?.apply === 'globs') {
		return 'globs';
	}
	const apply = stringField(data, 'apply');
	if (apply === 'always' || boolField(data, 'alwaysApply')) {
		return 'always';
	}
	if (apply === 'auto') {
		return 'auto';
	}
	if (globsOf(data, force).length > 0) {
		return 'globs';
	}
	// Cursor and Teenva files with a description and no globs are intelligent (a skill).
	// Claude rules with no `paths` apply to every file.
	if (hasFrontMatter && !isClaudeRulesFile(source)) {
		return 'auto';
	}
	return 'always';
}

/** `.claude/rules` and `~/.claude/rules`, including nested folders. */
function isClaudeRulesFile(source: string): boolean {
	const path = source.replace(/\\/g, '/');
	return path.startsWith('.claude/rules/') || path.includes('/.claude/rules/');
}

function globsOf(data: Record<string, string | boolean | string[]>, force?: { apply: 'always' } | { apply: 'globs'; globs: string[] }): string[] {
	if (force?.apply === 'globs') {
		return force.globs;
	}
	return [...patternList(data.globs), ...patternList(data.paths)];
}

function patternList(value: string | boolean | string[] | undefined): string[] {
	if (Array.isArray(value)) {
		return value.map(entry => entry.trim()).filter(entry => entry.length > 0);
	}
	if (typeof value === 'string') {
		return value.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0);
	}
	return [];
}

function agentsForce(filePath: string): { apply: 'always' } | { apply: 'globs'; globs: string[] } {
	const normalized = filePath.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	const dir = slash === -1 ? '' : normalized.slice(0, slash);
	const parent = dir.split('/').pop() ?? '';
	// `.claude/CLAUDE.md` is the project file, not a rule for the `.claude` folder.
	if (!dir || dir === '.' || parent === '.claude') {
		return { apply: 'always' };
	}
	return { apply: 'globs', globs: [`${dir}/**`] };
}

function sourceRank(source: ContextSource): number {
	if (source.role === 'user-rule') {
		return 0;
	}
	if (source.role === 'project-rule' && isCursorRule(source.path)) {
		return 1;
	}
	if (source.role === 'project-rule') {
		return 2;
	}
	if (source.role === 'agents') {
		return 3;
	}
	return 4;
}

function isCursorRule(filePath: string): boolean {
	const path = filePath.replace(/\\/g, '/');
	return path.includes('.cursor/rules') || path === '.cursorrules' || path.endsWith('/.cursorrules');
}

function toSkill(source: string, name: string, description: string, body: string, userInvokedOnly: boolean): Skill {
	const skill: Skill = { name, description: description || name, body, source };
	if (userInvokedOnly) {
		skill.userInvokedOnly = true;
	}
	return skill;
}

function formatRule(source: string, body: string): string {
	return `Source: ${source}\n\n${body}`;
}

/** Fills the cap from the end, because a later rule wins. The first rules are cut, and the order does not change. */
function capRules(rules: string[]): string[] {
	const kept: string[] = [];
	let used = 0;
	for (const rule of [...rules].reverse()) {
		const room = RULES_TOTAL_CAP - used;
		if (rule.length > room && room < MIN_RULE_ROOM) {
			break;
		}
		const text = rule.length <= room ? rule : `${rule.slice(0, room)}\n…[rule truncated]`;
		kept.unshift(text);
		used += text.length;
	}
	return kept;
}

function languageCounts(files: string[], ignore?: IgnoreSet): Array<[string, number]> {
	const counts = new Map<string, number>();
	for (const file of files) {
		if (shouldExcludePath(file, ignore) || isLockfile(file)) {
			continue;
		}
		const extension = extensionOf(file);
		const language = LANGUAGE_BY_EXT[extension];
		if (!language) {
			continue;
		}
		counts.set(language, (counts.get(language) ?? 0) + 1);
	}
	return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function summarizeManifest(manifest: { path: string; content: string }): string | undefined {
	const filePath = manifest.path.replace(/\\/g, '/');
	const base = baseName(filePath);
	if (base === 'package.json') {
		return summarizePackageJson(filePath, manifest.content);
	}
	if (base === 'go.mod') {
		const moduleLine = manifest.content.split('\n').find(line => line.startsWith('module '));
		return moduleLine ? `${filePath}: ${moduleLine.trim()}` : `${filePath}: Go module`;
	}
	if (base === 'Cargo.toml') {
		const name = manifest.content.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
		return name ? `${filePath}: Rust package ${name}` : `${filePath}: Rust package`;
	}
	if (base === 'pyproject.toml') {
		const name = manifest.content.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
		return name ? `${filePath}: Python project ${name}` : `${filePath}: Python project`;
	}
	return `${filePath}: manifest`;
}

function jsonRecord(content: string): Record<string, unknown> {
	return jsonRecordValue(JSON.parse(content));
}

function jsonRecordValue(value: unknown): Record<string, unknown> {
	if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
		return Object.fromEntries(Object.entries(value));
	}
	return {};
}

function summarizePackageJson(filePath: string, content: string): string {
	try {
		const parsed = jsonRecord(content);
		const name = typeof parsed.name === 'string' ? parsed.name : filePath;
		const scripts = jsonRecordValue(parsed.scripts);
		const lines = Object.entries(scripts).slice(0, 20).map(([key, value]) => `  - ${key}: ${String(value).slice(0, 120)}`);
		return lines.length > 0 ? `${filePath} (${name}) scripts:\n${lines.join('\n')}` : `${filePath} (${name}): no scripts`;
	} catch {
		return `${filePath}: package.json could not be parsed`;
	}
}

function folderRole(name: string): string {
	const lower = name.toLowerCase();
	const known: Record<string, string> = {
		src: 'source',
		source: 'source',
		lib: 'library',
		app: 'application',
		apps: 'applications',
		packages: 'packages',
		extensions: 'extensions',
		test: 'tests',
		tests: 'tests',
		docs: 'documentation',
		doc: 'documentation',
		scripts: 'scripts',
		script: 'scripts',
		'teenva-agent': 'agent runtime',
	};
	if (known[lower]) {
		return known[lower];
	}
	if (lower.includes('test')) {
		return 'tests';
	}
	if (lower.includes('doc')) {
		return 'documentation';
	}
	return 'folder';
}

interface FrontMatter {
	data: Record<string, string | boolean | Array<string>>;
	body: string;
	hasFrontMatter: boolean;
}

function splitFrontMatter(content: string): FrontMatter {
	const text = content.replace(/^\uFEFF/, '');
	if (!text.startsWith('---')) {
		return { data: {}, body: text, hasFrontMatter: false };
	}
	const end = text.indexOf('\n---', 3);
	if (end === -1) {
		return { data: {}, body: text, hasFrontMatter: false };
	}
	const raw = text.slice(text.indexOf('\n', 0) + 1, end);
	const body = text.slice(end + '\n---'.length).replace(/^\r?\n/, '');
	return { data: parseFrontMatter(raw), body, hasFrontMatter: true };
}

function parseFrontMatter(raw: string): Record<string, string | boolean | string[]> {
	const data: Record<string, string | boolean | string[]> = {};
	const lines = raw.split('\n');
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
		if (!match) {
			continue;
		}
		const key = match[1];
		const inline = match[2].trim();
		if (inline === '' || inline === '|' || inline === '>') {
			const items: string[] = [];
			while (index + 1 < lines.length && /^\s*-\s+/.test(lines[index + 1])) {
				index++;
				items.push(unquote(lines[index].replace(/^\s*-\s+/, '').trim()));
			}
			if (items.length > 0) {
				data[key] = items;
			}
			continue;
		}
		if (inline === 'true' || inline === 'false') {
			data[key] = inline === 'true';
			continue;
		}
		if (inline.startsWith('[')) {
			const items = jsonStringList(inline);
			if (items) {
				data[key] = items;
				continue;
			}
		}
		data[key] = unquote(inline);
	}
	return data;
}

function stringField(data: Record<string, string | boolean | string[]>, key: string): string {
	const value = data[key];
	return typeof value === 'string' ? value : '';
}

function boolField(data: Record<string, string | boolean | string[]>, key: string): boolean {
	return data[key] === true;
}

function jsonStringList(value: string): string[] | undefined {
	try {
		const parsed = JSON.parse(value);
		if (!Array.isArray(parsed)) {
			return undefined;
		}
		return parsed.map(entry => String(entry).trim()).filter(entry => entry.length > 0);
	} catch {
		return undefined;
	}
}

function unquote(value: string): string {
	if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
		return value.slice(1, -1);
	}
	return value;
}

function instructionName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, '/').replace(/\/SKILL\.md$/i, '');
	const base = baseName(normalized).replace(/\.mdc?$/i, '');
	return base || 'skill';
}

function globToRegExp(pattern: string): RegExp {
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
		source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
	}
	return new RegExp(`^${source}$`);
}

function toWorkspaceRelative(root: string, filePath: string): string {
	const normalizedRoot = root.replace(/\\/g, '/').replace(/\/$/, '');
	const normalized = filePath.replace(/\\/g, '/');
	if (normalized === normalizedRoot) {
		return '';
	}
	if (normalized.startsWith(`${normalizedRoot}/`)) {
		return normalized.slice(normalizedRoot.length + 1);
	}
	return normalized.replace(/^\.\//, '');
}

function firstLines(text: string, count: number): string {
	const trimmed = text.trim();
	if (!trimmed) {
		return '';
	}
	return trimmed.split('\n').slice(0, count).join('\n');
}

function cap(text: string, limit: number): string {
	if (text.length <= limit) {
		return text;
	}
	return `${text.slice(0, limit)}\n…[truncated]`;
}

function isLockfile(filePath: string): boolean {
	return LOCKFILES.has(baseName(filePath).toLowerCase());
}

function extensionOf(filePath: string): string {
	const base = baseName(filePath);
	const dot = base.lastIndexOf('.');
	return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

function baseName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	return slash === -1 ? normalized : normalized.slice(slash + 1);
}
