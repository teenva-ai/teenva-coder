/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import {
	assembleContext,
	buildRepoMap,
	comparePaths,
	comparePathsByDepth,
	loadIgnoreFromFiles,
	shouldExcludePath,
	vscodeExcludeGlob,
	type ContextSource,
	type IgnoreSet,
	type TeenvaContext,
	type WorkspaceListing,
} from '../../../../../teenva-agent/src/index.ts';
import type { Skill } from '../../../../../teenva-agent/src/types.ts';
import { TtlCache } from '../../../../../teenva-agent/src/ttl-cache.ts';
import { buildDesignSystemBlock } from '../../../../../teenva-agent/src/design-tokens.ts';
import { createHash } from 'node:crypto';
import { resolveRemote, storeRepoMapRemote } from './codeIndexSync';
import { remoteRequest } from '../../../../../teenva-agent/src/remote.ts';
import { backendOverviewNotes } from './teenvaBackend';
import { teenvaIndexFileCap } from './teenvaSettings';
import { workspaceArchitecture, workspaceIndexCoverage } from './workspaceSearchIndex';

const EXCLUDE = vscodeExcludeGlob();
const LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'Cargo.lock', 'go.sum', 'composer.lock', 'Gemfile.lock', 'poetry.lock'];
const MANIFESTS = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml'];
/** Max path depth for nested manifests (packages/foo/package.json = 3). */
const MANIFEST_MAX_DEPTH = 4;
const MANIFEST_CAP = 60;

const EMPTY_CONTEXT: TeenvaContext = { repoMap: '', rules: [], skills: [], globRules: [] };

/**
 * The map scans up to FILE_SCAN_CAP files and reads several instruction files. The agent prompt is
 * built for every model call, so without a cache a ten-turn task scans the workspace ten times,
 * and a file the agent just created changes the prompt prefix and defeats the server's prefix cache.
 * One result is reused for this long, and concurrent builds share it.
 */
export const WORKSPACE_CONTEXT_TTL_MS = 120_000;
const contextCache = new TtlCache<LoadedWorkspace>(WORKSPACE_CONTEXT_TTL_MS);

/** One scan. Each set of attached rule files is assembled from it once, so a changed setting needs no new scan. */
interface LoadedWorkspace {
	listing: WorkspaceListing;
	sources: ContextSource[];
	design: string;
	skills: Skill[];
	assembled: Map<string, TeenvaContext>;
}

/** Drops the cached map. Pass a root to drop only that folder. */
export function clearTeenvaWorkspaceContextCache(root?: string): void {
	if (!root) {
		contextCache.clear();
		return;
	}
	contextCache.clear(root);
	contextCache.clearMatching(key => key.startsWith(`${root}::`));
}

async function catalogCacheKey(root: string): Promise<string> {
	const remote = await resolveRemote();
	const identity = remote?.apiKey ? createHash('sha256').update(remote.apiKey).digest('hex').slice(0, 16) : 'anon';
	return `${root}::${identity}`;
}

/**
 * Reads the workspace map and Teenva, Cursor, and Claude instruction files. Cached for {@link WORKSPACE_CONTEXT_TTL_MS}.
 * `rules` leaves out the files the editor attaches itself: the ones in `attachedInstructions` (paths), or, when that is
 * unset, the ones its settings attach. `skills` leaves out the ones in the editor's own `<skills>` list.
 */
export async function loadTeenvaWorkspaceContext(root: string, attachedInstructions?: readonly string[]): Promise<TeenvaContext> {
	try {
		const loaded = await contextCache.get(await catalogCacheKey(root), () => scanWorkspace(root));
		const attached = attachedRuleSources(root, attachedInstructions);
		const key = [...attached].join('\n');
		let context = loaded.assembled.get(key);
		if (!context) {
			const { repoMap, rules, globRules } = assembleContext(loaded.listing, loaded.sources, attached);
			context = { repoMap: withDesign(repoMap, loaded.design), rules, globRules, skills: loaded.skills };
			loaded.assembled.set(key, context);
		}
		return context;
	} catch {
		return EMPTY_CONTEXT;
	}
}

async function scanWorkspace(root: string): Promise<LoadedWorkspace> {
	const [listing, sources] = await Promise.all([loadListing(root), loadSources(root)]);
	// Static per workspace (cached with the scan). Appended to the map so the prompt trim keeps its own sections.
	const design = await loadDesignSystemBlock(root, listing).catch(() => '');
	// The backend copy is read without the rules, so it keeps the AGENTS.md excerpt.
	pushRepoMap(root, withDesign(buildRepoMap(listing), design));
	const [catalog, editor] = await Promise.all([loadBackendCatalogSkills(), editorSkills()]);
	const skills = mergeCatalogSkills(await localSkills(root, assembleContext(listing, sources).skills, editor), catalog, editor.names);
	return { listing, sources, design, skills, assembled: new Map() };
}

function withDesign(repoMap: string, design: string): string {
	return [repoMap, design].filter(part => part.length > 0).join('\n\n');
}

/** Rule files the editor attaches on its own, by the source path `loadSources` gives them. */
const CLAUDE_FILES = ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '~/.claude/CLAUDE.md'];

function attachedRuleSources(root: string, attachedInstructions: readonly string[] | undefined): Set<string> {
	if (attachedInstructions) {
		const paths = new Set(attachedInstructions);
		return new Set(['AGENTS.md', ...CLAUDE_FILES].filter(source => paths.has(sourcePath(root, source))));
	}
	if (setting('chat.customizations.strictPluginOnlyCustomization') === true) {
		return new Set();
	}
	const attached = [
		...(setting('chat.useAgentsMdFile') === true ? ['AGENTS.md'] : []),
		...(setting('chat.useClaudeMdFile') === true ? CLAUDE_FILES : []),
	];
	// The editor looks only in its workspace folders and the home folder.
	return new Set(attached.filter(source => source.startsWith('~/') || folderFor(root) !== undefined));
}

function setting(key: string): unknown {
	return vscode.workspace.getConfiguration?.()?.get<unknown>(key);
}

/** Absolute path of a {@link ContextSource} path. */
function sourcePath(root: string, source: string): string {
	return source.startsWith('~/') ? path.join(homedir(), source.slice(2)) : path.join(root, source);
}

interface EditorSkills {
	/** Lower-case names. */
	names: Set<string>;
	files: Set<string>;
}

/** Same defaults as `DEFAULT_SKILL_SOURCE_FOLDERS` in the editor. `chat.agentSkillsLocations` changes them. */
const EDITOR_SKILL_FOLDERS = ['.agents/skills', '.github/skills', '.claude/skills', '~/.agents/skills', '~/.copilot/skills', '~/.claude/skills'];

/**
 * Skills the editor puts in its own `<skills>` list: one folder deep, named after the folder, and only with a
 * description. Skills from plugins, or behind a `when` clause, cannot be seen from here. A repeated name is harmless,
 * because the skill tool looks in the editor's list first.
 */
async function editorSkills(): Promise<EditorSkills> {
	const names = new Set<string>();
	const files = new Set<string>();
	if (setting('chat.useAgentSkills') !== true) {
		return { names, files };
	}
	for (const extension of vscode.extensions?.all ?? []) {
		const contributed = (extension.packageJSON as { contributes?: { chatSkills?: unknown } } | undefined)?.contributes?.chatSkills;
		for (const skill of Array.isArray(contributed) ? contributed as { path?: unknown; when?: unknown; sessionTypes?: unknown }[] : []) {
			const forChat = !Array.isArray(skill.sessionTypes) || skill.sessionTypes.includes('local');
			if (typeof skill.path === 'string' && !skill.when && forChat) {
				names.add(path.posix.basename(path.posix.dirname(skill.path)).toLowerCase());
			}
		}
	}
	if (setting('chat.customizations.strictPluginOnlyCustomization') === true) {
		return { names, files };
	}
	const configured = setting('chat.agentSkillsLocations');
	const locations: Record<string, unknown> = {
		...Object.fromEntries(EDITOR_SKILL_FOLDERS.map(folder => [folder, true])),
		...(configured && typeof configured === 'object' ? configured : {}),
	};
	const roots = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
	const folders = Object.keys(locations)
		.filter(location => locations[location] === true && !path.isAbsolute(location))
		.flatMap(location => location.startsWith('~/') ? [sourcePath('', location)] : roots.map(root => path.join(root, location)));
	await Promise.all(folders.map(async folder => {
		for (const name of await childFolders(folder)) {
			const file = path.join(folder, name, 'SKILL.md');
			const content = await readText(file);
			if (content && /^---\r?\n(?:(?!---)[^\n]*\n)*?description:[ \t]*\S/.test(content)) {
				names.add(name.toLowerCase());
				files.add(file);
			}
		}
	}));
	return { names, files };
}

async function childFolders(folder: string): Promise<string[]> {
	try {
		const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(folder));
		return entries.filter(([, kind]) => (kind & vscode.FileType.Directory) !== 0).map(([name]) => name);
	} catch {
		return [];
	}
}

/** Local skills the editor does not list, without files that a link takes out of the workspace and the skill folders. */
async function localSkills(root: string, skills: readonly Skill[], editor: EditorSkills): Promise<Skill[]> {
	const kept: Skill[] = [];
	for (const skill of skills) {
		const source = skill.source ?? '';
		if (editor.names.has(skill.name.toLowerCase()) || editor.files.has(sourcePath(root, source))) {
			continue;
		}
		if (await staysInKnownFolder(root, source)) {
			kept.push(skill);
		}
	}
	return kept;
}

async function staysInKnownFolder(root: string, source: string): Promise<boolean> {
	// `.teenva/skills`, `~/.cursor/rules` and so on: the folder `loadSources` searched.
	const folder = source.split('/').slice(0, source.startsWith('~/') ? 3 : 2).join('/');
	const allowed = source.startsWith('~/') ? [sourcePath(root, folder)] : [root, sourcePath(root, folder)];
	try {
		const file = await realpath(sourcePath(root, source));
		for (const parent of allowed) {
			if (file.startsWith(`${await realpath(parent)}${path.sep}`)) {
				return true;
			}
		}
	} catch {
		// Not a readable local file.
	}
	return false;
}

/** A local skill by name, for the skill tool. The name is only compared with the loaded list, never used as a path. */
export async function loadLocalSkill(root: string, name: string): Promise<{ skill: Skill; file: string } | undefined> {
	const needle = name.trim().toLowerCase();
	const { skills } = await loadTeenvaWorkspaceContext(root);
	const skill = skills.find(item => item.source !== undefined && !item.userInvokedOnly && item.name.toLowerCase() === needle);
	return skill?.source ? { skill, file: sourcePath(root, skill.source) } : undefined;
}

type CatalogSkill = { id?: string; name?: string; description?: string; content?: string; trust_status?: string };

export async function loadBackendCatalogSkill(name: string): Promise<CatalogSkill | undefined> {
	const needle = name.trim().toLowerCase();
	if (!needle) {
		return undefined;
	}
	const catalog = await loadBackendCatalogSkills();
	return catalog.find(item => String(item.name || item.id || '').trim().toLowerCase() === needle);
}

async function loadBackendCatalogSkills(): Promise<CatalogSkill[]> {
	try {
		const remote = await resolveRemote();
		if (!remote) {
			return [];
		}
		const response = await remoteRequest(remote, 'GET', '/skills/catalog');
		if (response.status < 200 || response.status >= 300) {
			return [];
		}
		const parsed = JSON.parse(response.text) as unknown;
		return Array.isArray(parsed) ? parsed as CatalogSkill[] : [];
	} catch {
		return [];
	}
}

function mergeCatalogSkills(local: readonly Skill[], catalog: CatalogSkill[], editorNames: ReadonlySet<string>): Skill[] {
	const names = new Set([...editorNames, ...local.map(skill => skill.name.toLowerCase())]);
	const merged = [...local];
	for (const item of catalog) {
		const name = String(item.name || item.id || '').trim();
		const status = String(item.trust_status || 'trusted');
		if (!name || names.has(name.toLowerCase())) {
			continue;
		}
		if (status !== 'verified' && status !== 'trusted') {
			continue;
		}
		names.add(name.toLowerCase());
		merged.push({
			name,
			description: String(item.description || name),
			body: String(item.content || ''),
		});
	}
	return merged;
}

/** The 'Design system' block (frameworks, token files, key tokens). Empty when none is detected or TEENVA_DESIGN_SYSTEM=0. */
async function loadDesignSystemBlock(root: string, listing: WorkspaceListing): Promise<string> {
	return buildDesignSystemBlock(listing.files, relative => readText(path.join(root, relative), 128_000), { manifests: listing.manifests });
}

const pushedMapHash = new Map<string, string>();

/** Keep the backend copy of the repo map current, so the web chat and cloud agents need no scan. Skipped when unchanged. */
function pushRepoMap(root: string, map: string): void {
	if (!map) {
		return;
	}
	const hash = createHash('sha256').update(map).digest('hex');
	if (pushedMapHash.get(root) === hash) {
		return;
	}
	void storeRepoMapRemote(root, map).then(ok => {
		if (ok) {
			pushedMapHash.set(root, hash);
		}
	});
}

async function loadListing(root: string): Promise<WorkspaceListing> {
	const folder = folderFor(root);
	const ignore = await loadWorkspaceIgnore(root);
	const cap = teenvaIndexFileCap();
	// One file past the cap tells a full scan from a truncated one.
	const found = folder ? await relativeFiles(folder, '**/*', cap + 1) : [];
	const scanned = found.length > cap ? found.slice(0, cap) : found;
	const files = scanned
		.map(file => file.split(path.sep).join('/'))
		.filter(file => !shouldExcludePath(file, ignore))
		.sort(comparePaths);
	const directories = directoriesFromFiles(files);
	const manifests = await readManifests(root);
	const readme = await readText(path.join(root, 'README.md'), 8_000);
	const agentsExcerpt = await readText(path.join(root, 'AGENTS.md'), 8_000);
	const lockfiles: string[] = [];
	for (const name of LOCKFILES) {
		if (await exists(path.join(root, name))) {
			lockfiles.push(name);
		}
	}
	const configKeys = await loadEnvKeyNames(root);
	const architectureNotes = architectureNotesFrom(files, manifests);
	const graph = await workspaceArchitecture(root);
	// The backend's cached overview fills only what the local graph lacks (stack, prose summary). The local path stays the source.
	const backendNotes = await backendOverviewNotes(root, { hasGraph: !!graph && graph.modules.length > 0, hasSummary: !!graph?.summary }, () => clearTeenvaWorkspaceContextCache(root));
	const indexed = workspaceIndexCoverage(root);
	const scan = {
		found: Math.max(found.length, indexed?.found ?? 0),
		indexed: files.length,
		cap,
		truncated: found.length > cap || indexed?.truncated === true,
	};
	return {
		directories,
		files,
		manifests,
		readme,
		agentsExcerpt,
		lockfiles,
		ignore,
		configKeys,
		architectureNotes: [...architectureNotes, ...backendNotes],
		graph: graph && graph.modules.length > 0 ? graph : undefined,
		scan,
		stableOrder: true,
		compactOutline: true,
	};
}

async function loadWorkspaceIgnore(root: string): Promise<IgnoreSet> {
	const contents: Array<{ path: string; content: string }> = [];
	const folder = folderFor(root);
	if (folder) {
		const nested = await relativeFiles(folder, '**/{.gitignore,.teenvaignore}', 80);
		for (const relative of nested) {
			const content = await readText(path.join(root, relative));
			if (content) {
				contents.push({ path: relative.split(path.sep).join('/'), content });
			}
		}
	}
	if (contents.length === 0) {
		for (const name of ['.gitignore', '.teenvaignore']) {
			const content = await readText(path.join(root, name));
			if (content) {
				contents.push({ path: name, content });
			}
		}
	}
	return loadIgnoreFromFiles(contents);
}

async function loadEnvKeyNames(root: string): Promise<string[]> {
	const keys = new Set<string>();
	for (const name of ['.env.example', '.env.sample', '.env.template', '.env']) {
		const content = await readText(path.join(root, name), 16_000);
		if (!content) {
			continue;
		}
		for (const match of content.matchAll(/^(?:export\s+)?([A-Za-z_][\w]*)\s*=/gm)) {
			if (match[1] && !match[1].startsWith('#')) {
				keys.add(match[1]);
			}
		}
	}
	return [...keys].sort((a, b) => a.localeCompare(b)).slice(0, 60);
}

function architectureNotesFrom(
	files: string[],
	manifests: Array<{ path: string; content: string }>,
): string[] {
	const notes: string[] = [];
	const tops = new Map<string, number>();
	for (const file of files) {
		const top = file.split('/')[0];
		if (top && file.includes('/')) {
			tops.set(top, (tops.get(top) ?? 0) + 1);
		}
	}
	const ranked = [...tops.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
	if (ranked.length > 0) {
		notes.push(`Top folders by file count: ${ranked.map(([name, count]) => `${name}/ (${count})`).join(', ')}`);
	}
	const pkg = manifests.find(item => item.path === 'package.json' || item.path.endsWith('/package.json'));
	if (pkg) {
		try {
			const parsed = JSON.parse(pkg.content) as { name?: string; workspaces?: unknown };
			if (typeof parsed.name === 'string' && parsed.name) {
				notes.push(`Package name: ${parsed.name}`);
			}
			if (parsed.workspaces) {
				notes.push('Workspace / monorepo manifests detected.');
			}
		} catch {
			// ignore bad package.json
		}
	}
	const hasBackend = files.some(file => /(?:^|\/)(?:backend|server|api)\//.test(file));
	const hasFrontend = files.some(file => /(?:^|\/)(?:frontend|web|ui|app)\//.test(file) || file.endsWith('.svelte') || file.endsWith('.tsx'));
	if (hasBackend && hasFrontend) {
		notes.push('Likely split frontend/backend layout.');
	}
	return notes.slice(0, 8);
}

/** Unique folder paths (all depths) derived from the scanned file list. */
function directoriesFromFiles(files: string[]): string[] {
	const dirs = new Set<string>();
	for (const file of files) {
		const normalized = file.replace(/\\/g, '/');
		const parts = normalized.split('/').filter(Boolean);
		for (let index = 1; index < parts.length; index++) {
			dirs.add(parts.slice(0, index).join('/'));
		}
	}
	return [...dirs].sort((a, b) => a.localeCompare(b));
}

async function loadSources(root: string): Promise<ContextSource[]> {
	const sources: ContextSource[] = [];
	sources.push(...await loadUserSources());
	const folder = folderFor(root);
	if (!folder) {
		return sources;
	}
	const relativePaths = (await Promise.all([
		relativeFiles(folder, '.teenva/rules/**/*.md', 40),
		relativeFiles(folder, '.teenva/rules/**/*.mdc', 40),
		relativeFiles(folder, '.cursor/rules/**/*.md', 40),
		relativeFiles(folder, '.cursor/rules/**/*.mdc', 40),
		relativeFiles(folder, '.claude/rules/**/*.md', 40),
		relativeFiles(folder, '.claude/rules/**/*.mdc', 40),
		relativeFiles(folder, '.cursorrules', 1),
		relativeFiles(folder, '**/AGENTS.md', 20),
		relativeFiles(folder, '**/CLAUDE.md', 20),
		relativeFiles(folder, '**/CLAUDE.local.md', 20),
		relativeFiles(folder, '.teenva/skills/**/SKILL.md', 30),
		relativeFiles(folder, '.cursor/skills/**/SKILL.md', 30),
		relativeFiles(folder, '.claude/skills/**/SKILL.md', 30),
	])).flat();
	for (const relative of relativePaths) {
		const role = roleFor(relative);
		if (!role) {
			continue;
		}
		const content = await readText(path.join(root, relative));
		if (content) {
			sources.push({ path: relative.split(path.sep).join('/'), content, role });
		}
	}
	return sources;
}

const USER_RULE_CAP = 40;

async function loadUserSources(): Promise<ContextSource[]> {
	const sources: ContextSource[] = [];
	const home = homedir();
	const userRule = await readText(path.join(home, '.teenva', 'rules.md'));
	if (userRule) {
		sources.push({ path: '~/.teenva/rules.md', content: userRule, role: 'user-rule' });
	}
	for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
		const content = await readText(path.join(home, '.claude', name));
		if (content) {
			sources.push({ path: `~/.claude/${name}`, content, role: 'user-rule' });
		}
	}
	for (const filePath of await listMarkdownFiles(path.join(home, '.claude', 'rules'), USER_RULE_CAP)) {
		const content = await readText(filePath);
		if (!content) {
			continue;
		}
		const relative = path.relative(path.join(home, '.claude'), filePath).split(path.sep).join('/');
		sources.push({ path: `~/.claude/${relative}`, content, role: 'user-rule' });
	}
	for (const filePath of await listMarkdownFiles(path.join(home, '.cursor', 'rules'), USER_RULE_CAP)) {
		const content = await readText(filePath);
		if (!content) {
			continue;
		}
		const relative = path.relative(path.join(home, '.cursor'), filePath).split(path.sep).join('/');
		sources.push({ path: `~/.cursor/${relative}`, content, role: 'user-rule' });
	}
	for (const filePath of await listMarkdownFiles(path.join(home, '.teenva', 'rules'), USER_RULE_CAP)) {
		const content = await readText(filePath);
		if (!content) {
			continue;
		}
		const relative = path.relative(path.join(home, '.teenva'), filePath).split(path.sep).join('/');
		sources.push({ path: `~/.teenva/${relative}`, content, role: 'user-rule' });
	}
	return sources;
}

async function listMarkdownFiles(directory: string, max: number): Promise<string[]> {
	const found: string[] = [];
	const pending = [directory];
	while (pending.length > 0 && found.length < max) {
		const current = pending.pop();
		if (!current) {
			break;
		}
		let entries: [string, vscode.FileType][];
		try {
			entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(current));
		} catch {
			continue;
		}
		for (const [name, kind] of entries) {
			if (found.length >= max) {
				break;
			}
			if (kind & vscode.FileType.SymbolicLink) {
				continue;
			}
			const child = path.join(current, name);
			if (kind & vscode.FileType.Directory) {
				if (name !== 'node_modules' && name !== '.git') {
					pending.push(child);
				}
				continue;
			}
			if ((kind & vscode.FileType.File) && (name.endsWith('.md') || name.endsWith('.mdc'))) {
				found.push(child);
			}
		}
	}
	return found;
}

function roleFor(relative: string): ContextSource['role'] | undefined {
	const normalized = relative.split(path.sep).join('/');
	const base = normalized.split('/').pop() ?? '';
	if (normalized.startsWith('.teenva/skills/') || normalized.startsWith('.cursor/skills/') || normalized.startsWith('.claude/skills/')) {
		return 'skill';
	}
	if (
		normalized.startsWith('.teenva/rules/')
		|| normalized.startsWith('.cursor/rules/')
		|| normalized.startsWith('.claude/rules/')
		|| normalized === '.cursorrules'
	) {
		return 'project-rule';
	}
	if (base === 'AGENTS.md' || base === 'CLAUDE.md' || base === 'CLAUDE.local.md') {
		return 'agents';
	}
	return undefined;
}

async function readManifests(root: string): Promise<Array<{ path: string; content: string }>> {
	const folder = folderFor(root);
	if (!folder) {
		return [];
	}
	const manifests: Array<{ path: string; content: string }> = [];
	for (const name of MANIFESTS) {
		if (manifests.length >= MANIFEST_CAP) {
			break;
		}
		const paths = (await relativeFiles(folder, `**/${name}`, MANIFEST_CAP)).sort((a, b) => comparePathsByDepth(a.split(path.sep).join('/'), b.split(path.sep).join('/')));
		for (const relative of paths) {
			if (manifests.length >= MANIFEST_CAP) {
				break;
			}
			const depth = relative.split(/[/\\]/).filter(Boolean).length;
			if (depth > MANIFEST_MAX_DEPTH) {
				continue;
			}
			const content = await readText(path.join(root, relative), 32_000);
			if (content) {
				manifests.push({ path: relative.split(path.sep).join('/'), content });
			}
		}
	}
	return manifests;
}

async function relativeFiles(folder: vscode.WorkspaceFolder, pattern: string, max: number): Promise<string[]> {
	const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, pattern), EXCLUDE, max);
	const root = folder.uri.fsPath;
	// The search returns files in any order.
	return uris
		.map(uri => path.relative(root, uri.fsPath))
		.filter(relative => relative.length > 0 && !relative.startsWith('..'))
		.sort(comparePaths);
}

function folderFor(root: string): vscode.WorkspaceFolder | undefined {
	return vscode.workspace.workspaceFolders?.find(folder => folder.uri.fsPath === root);
}

async function readText(filePath: string, limit = 64_000): Promise<string | undefined> {
	try {
		const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(filePath));
		const text = new TextDecoder().decode(bytes);
		return text.length > limit ? text.slice(0, limit) : text;
	} catch {
		return undefined;
	}
}

async function exists(filePath: string): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(vscode.Uri.file(filePath));
		return true;
	} catch {
		return false;
	}
}
