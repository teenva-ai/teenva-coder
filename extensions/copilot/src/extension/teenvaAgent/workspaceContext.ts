/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { homedir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { assembleContext, type ContextSource, type TeenvaContext, type WorkspaceListing } from '../../../../../teenva-agent/src/index.ts';

const EXCLUDE = '{**/node_modules/**,**/.git/**,**/out/**,**/dist/**,**/build/**,**/coverage/**}';
const LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'Cargo.lock', 'go.sum', 'composer.lock', 'Gemfile.lock', 'poetry.lock'];
const MANIFESTS = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml'];

const EMPTY_CONTEXT: TeenvaContext = { repoMap: '', rules: [], skills: [], globRules: [] };

/** Reads the workspace map and Teenva, Cursor, and Claude instruction files once per turn. */
export async function loadTeenvaWorkspaceContext(root: string): Promise<TeenvaContext> {
	try {
		const [listing, sources] = await Promise.all([loadListing(root), loadSources(root)]);
		return assembleContext(listing, sources);
	} catch {
		return EMPTY_CONTEXT;
	}
}

async function loadListing(root: string): Promise<WorkspaceListing> {
	const folder = folderFor(root);
	const directories = folder ? await topDirectories(folder.uri) : [];
	const files = folder ? await relativeFiles(folder, '**/*', 4000) : [];
	const manifests = await readManifests(root);
	const readme = await readText(path.join(root, 'README.md'), 8_000);
	const agentsExcerpt = await readText(path.join(root, 'AGENTS.md'), 8_000);
	const lockfiles: string[] = [];
	for (const name of LOCKFILES) {
		if (await exists(path.join(root, name))) {
			lockfiles.push(name);
		}
	}
	return {
		directories,
		files,
		manifests,
		readme,
		agentsExcerpt,
		lockfiles,
	};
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
		const paths = await relativeFiles(folder, `**/${name}`, 30);
		for (const relative of paths) {
			if (relative.split(/[/\\]/).length > 2) {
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

async function topDirectories(uri: vscode.Uri): Promise<string[]> {
	try {
		const entries = await vscode.workspace.fs.readDirectory(uri);
		return entries.filter(([, kind]) => kind === vscode.FileType.Directory).map(([name]) => name);
	} catch {
		return [];
	}
}

async function relativeFiles(folder: vscode.WorkspaceFolder, pattern: string, max: number): Promise<string[]> {
	const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, pattern), EXCLUDE, max);
	const root = folder.uri.fsPath;
	return uris
		.map(uri => path.relative(root, uri.fsPath))
		.filter(relative => relative.length > 0 && !relative.startsWith('..'));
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
