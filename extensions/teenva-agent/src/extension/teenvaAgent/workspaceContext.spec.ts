/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
	root: '',
	home: '',
	open: true,
	settings: {} as Record<string, unknown>,
	extensions: [] as unknown[],
	catalog: [] as unknown[],
}));

vi.mock('node:os', async importOriginal => {
	const actual = await importOriginal<typeof import('node:os')>();
	return { ...actual, homedir: () => state.home || actual.homedir() };
});

vi.mock('./codeIndexSync', async importOriginal => ({
	...await importOriginal<typeof import('./codeIndexSync')>(),
	resolveRemote: async () => ({ baseUrl: 'http://127.0.0.1:0', token: 'test' }),
	storeRepoMapRemote: async () => true,
}));

vi.mock('../../../../../teenva-agent/src/remote.ts', async importOriginal => ({
	...await importOriginal<typeof import('../../../../../teenva-agent/src/remote.ts')>(),
	remoteRequest: async (_remote: unknown, _method: string, url: string) => url === '/skills/catalog'
		? { status: 200, text: JSON.stringify(state.catalog) }
		: { status: 404, text: '' },
}));

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const nodeFs = await import('node:fs/promises');
	const nodePath = await import('node:path');
	const { globMatches } = await import('../../../../../teenva-agent/src/context.ts');
	const folders = () => state.open ? [{ uri: actual.Uri.file(state.root), name: 'app', index: 0 }] : [];
	const kindOf = (entry: { isDirectory(): boolean; isSymbolicLink(): boolean }) => (entry.isDirectory() ? 2 : 1) | (entry.isSymbolicLink() ? 64 : 0);
	const overrides = {
		...actual,
		FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
		RelativePattern: class { constructor(readonly base: unknown, readonly pattern: string) { } },
		workspace: {
			get workspaceFolders() { return folders(); },
			getWorkspaceFolder: (uri: { fsPath: string }) => folders().find(folder => uri.fsPath.startsWith(folder.uri.fsPath)),
			getConfiguration: () => ({ get: (key: string) => state.settings[key] }),
			asRelativePath: (uri: { fsPath: string }) => nodePath.relative(state.root, uri.fsPath),
			findFiles: async (include: { pattern: string } | string) => {
				const pattern = typeof include === 'string' ? include : include.pattern;
				const entries = await nodeFs.readdir(state.root, { recursive: true, withFileTypes: true });
				return entries
					.filter(entry => !entry.isDirectory())
					.map(entry => nodePath.join(entry.parentPath, entry.name))
					.filter(file => globMatches(pattern, nodePath.relative(state.root, file)))
					.map(file => actual.Uri.file(file));
			},
			fs: {
				readFile: (uri: { fsPath: string }) => nodeFs.readFile(uri.fsPath),
				stat: async (uri: { fsPath: string }) => {
					const stat = await nodeFs.stat(uri.fsPath);
					return { type: stat.isDirectory() ? 2 : 1, size: stat.size, ctime: 0, mtime: stat.mtimeMs };
				},
				readDirectory: async (uri: { fsPath: string }) =>
					(await nodeFs.readdir(uri.fsPath, { withFileTypes: true })).map(entry => [entry.name, kindOf(entry)]),
			},
		},
		extensions: { get all() { return state.extensions; } },
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { clearTeenvaWorkspaceContextCache, loadLocalSkill, loadTeenvaWorkspaceContext } from './workspaceContext';

const EDITOR_DEFAULTS = { 'chat.useAgentsMdFile': true, 'chat.useClaudeMdFile': true, 'chat.useAgentSkills': true };

async function write(file: string, content: string): Promise<void> {
	const target = path.isAbsolute(file) ? file : path.join(state.root, file);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, content);
}

const skill = (name: string, body = `Body of ${name}.`) => `---\nname: ${name}\ndescription: Use for ${name}\n---\n${body}\n`;

let base = '';

beforeEach(async () => {
	base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'teenva-context-')));
	state.root = path.join(base, 'app');
	state.home = path.join(base, 'home');
	state.open = true;
	state.settings = { ...EDITOR_DEFAULTS };
	state.extensions = [];
	state.catalog = [];
	await fs.mkdir(state.root);
	await fs.mkdir(state.home);
});

afterEach(async () => {
	clearTeenvaWorkspaceContextCache(state.root);
	await fs.rm(base, { recursive: true, force: true });
});

async function rulesText(attached?: readonly string[]): Promise<string> {
	return (await loadTeenvaWorkspaceContext(state.root, attached)).rules.join('\n');
}

test('a rule file is left out only when the editor attaches it', async () => {
	await write('AGENTS.md', 'Agents rule.');
	await write('CLAUDE.md', 'Claude rule.');
	await write('.teenva/rules/own.md', 'Teenva rule.');

	const both = await loadTeenvaWorkspaceContext(state.root);
	expect(both.rules.join('\n')).toContain('Teenva rule.');
	expect(both.rules.join('\n')).not.toMatch(/Agents rule|Claude rule/);
	expect(both.repoMap).not.toContain('Agents rule.');

	// A changed setting applies at once, without a new scan.
	state.settings['chat.useAgentsMdFile'] = false;
	expect(await rulesText()).toContain('Agents rule.');
	expect(await rulesText()).not.toContain('Claude rule.');
	state.settings['chat.useClaudeMdFile'] = false;
	expect(await rulesText()).toContain('Claude rule.');

	state.settings = { ...EDITOR_DEFAULTS, 'chat.customizations.strictPluginOnlyCustomization': true };
	expect(await rulesText()).toMatch(/Claude rule[\s\S]*Agents rule|Agents rule[\s\S]*Claude rule/);
});

test('the files attached to the request win over the settings', async () => {
	await write('AGENTS.md', 'Agents rule.');
	await write('CLAUDE.md', 'Claude rule.');
	expect(await rulesText([])).toMatch(/Agents rule/);
	expect(await rulesText([])).toMatch(/Claude rule/);
	const text = await rulesText([path.join(state.root, 'AGENTS.md')]);
	expect(text).not.toContain('Agents rule.');
	expect(text).toContain('Claude rule.');
});

test('a folder that is not open keeps the AGENTS.md excerpt, because the editor attaches nothing there', async () => {
	await write('AGENTS.md', 'Agents rule.');
	state.open = false;
	expect((await loadTeenvaWorkspaceContext(state.root)).repoMap).toContain('Agents rule.');
});

test('lists only the skills that the editor does not list', async () => {
	await write('.teenva/skills/deploy/SKILL.md', skill('deploy'));
	await write('.cursor/skills/migrate/SKILL.md', skill('migrate'));
	await write('.claude/skills/shared/SKILL.md', skill('shared'));
	await write('.teenva/skills/bundled/SKILL.md', skill('bundled'));
	await write('.teenva/rules/perf.md', '---\ndescription: Performance work\napply: auto\n---\nMeasure first.');
	state.extensions = [{ packageJSON: { contributes: { chatSkills: [{ path: './assets/bundled/SKILL.md' }, { path: './assets/deploy/SKILL.md', sessionTypes: ['cloud'] }] } } }];

	const names = async () => (await loadTeenvaWorkspaceContext(state.root)).skills.map(item => item.name).sort();
	expect(await names()).toEqual(['deploy', 'migrate', 'perf']);

	clearTeenvaWorkspaceContextCache(state.root);
	state.settings['chat.agentSkillsLocations'] = { '.claude/skills': false };
	expect(await names()).toEqual(['deploy', 'migrate', 'perf', 'shared']);
});

test('server skills are listed unless the editor or the project already has the name', async () => {
	await write('.teenva/skills/deploy/SKILL.md', skill('deploy'));
	await write('.claude/skills/shared/SKILL.md', skill('shared'));
	state.catalog = [
		{ name: 'Shared', content: 'server copy' },
		{ name: 'deploy', content: 'server copy' },
		{ name: 'server-only', description: 'From the server', content: 'server body' },
		{ name: 'unsafe', content: 'x', trust_status: 'blocked' },
	];
	const { skills } = await loadTeenvaWorkspaceContext(state.root);
	expect(skills.map(item => item.name)).toEqual(['deploy', 'server-only']);
	// The skill tool loads a server skill through its own path.
	expect(await loadLocalSkill(state.root, 'server-only')).toBeUndefined();
});

test('the skill tool can load a local skill and an auto rule by name, and nothing else', async () => {
	await write('.teenva/skills/deploy/SKILL.md', skill('deploy', 'Run the deploy script.'));
	await write('.teenva/rules/perf.md', '---\ndescription: Performance work\napply: auto\n---\nMeasure first.');
	await write('secret.md', 'secret');

	const deploy = await loadLocalSkill(state.root, 'Deploy');
	expect(deploy?.skill.body).toContain('Run the deploy script.');
	expect(deploy?.file).toBe(path.join(state.root, '.teenva/skills/deploy/SKILL.md'));
	expect((await loadLocalSkill(state.root, 'perf'))?.skill.body).toContain('Measure first.');
	for (const name of ['../../secret', 'secret.md', path.join(state.root, 'secret.md'), '']) {
		expect(await loadLocalSkill(state.root, name)).toBeUndefined();
	}
});

test('a link to a file outside the workspace is not a skill', async () => {
	await write(path.join(base, 'outside/SKILL.md'), skill('leak', 'outside text'));
	await fs.mkdir(path.join(state.root, '.teenva/skills/leak'), { recursive: true });
	await fs.symlink(path.join(base, 'outside/SKILL.md'), path.join(state.root, '.teenva/skills/leak/SKILL.md'));
	expect((await loadTeenvaWorkspaceContext(state.root)).skills).toEqual([]);
	expect(await loadLocalSkill(state.root, 'leak')).toBeUndefined();
});
