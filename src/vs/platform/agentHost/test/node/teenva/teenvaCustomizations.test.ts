/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../environment/common/environment.js';
import { FileService } from '../../../../files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../files/common/inMemoryFilesystemProvider.js';
import { DiskFileSystemProvider } from '../../../../files/node/diskFileSystemProvider.js';
import { NullLogService } from '../../../../log/common/log.js';
import type { IActiveClient } from '../../../common/agent.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../../common/agentHostCustomizationUri.js';
import { IAgentPluginManager, type ISyncedCustomization } from '../../../common/agentPluginManager.js';
import { readCustomizationSourceUri } from '../../../common/meta/agentCustomizationMeta.js';
import { toClientPluginStandaloneMeta } from '../../../common/meta/clientPluginCustomizationMeta.js';
import { CustomizationEnablementKind, CustomizationLoadStatus, CustomizationType } from '../../../common/state/protocol/state.js';
import { customizationId, type ClientPluginCustomization, type Customization, type PluginCustomization } from '../../../common/state/sessionState.js';
import { IAgentHostChatOwnershipService } from '../../../node/agentHostChatOwnershipService.js';
import { IAgentHostCustomizationEnablementService, type CustomizationEnablementResolution, type ICustomizationEnablementTarget } from '../../../node/agentHostCustomizationEnablementService.js';
import { TeenvaCustomizations } from '../../../node/teenva/teenvaCustomizations.js';
import type { ITeenvaChatCustomizations } from '../../../node/teenva/teenvaFeatures.js';
import { expandBraces, toLoopTools } from '../../../node/teenva/teenvaPluginReader.js';

const CHAT = URI.parse('ahp-chat://one/default');

function loadOf(item: Customization): PluginCustomization['load'] {
	return item.type === CustomizationType.Plugin ? item.load : undefined;
}

/** Hands out folders that are already on the host, and counts the syncs. */
class FakePluginManager extends mock<IAgentPluginManager>() {
	readonly synced: string[] = [];
	readonly dirs = new Map<string, URI>();
	error: string | undefined;
	gate: DeferredPromise<void> | undefined;

	override async syncCustomizations(_clientId: string, customizations: ClientPluginCustomization[]): Promise<ISyncedCustomization[]> {
		this.synced.push(...customizations.map(ref => `${ref.name}@${ref.nonce ?? ''}`));
		await this.gate?.p;
		return customizations.map(ref => this.error !== undefined
			? { customization: { ...ref, load: { kind: CustomizationLoadStatus.Error, message: this.error } } }
			: { customization: ref, pluginDir: this.dirs.get(`${ref.uri}@${ref.nonce ?? ''}`) });
	}
}

class FakeEnablement extends mock<IAgentHostCustomizationEnablementService>() {
	readonly off = new Set<string>();
	override readonly onDidChange = Event.None;
	override async initializeSession(): Promise<void> { }
	override resolve(_session: string, target: ICustomizationEnablementTarget): CustomizationEnablementResolution {
		return this.off.has(target.name)
			? { kind: 'resolved', enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }], enabled: false, workingDirectory: { kind: 'workspaceless' } }
			: { kind: 'resolved', enablement: [], enabled: true, workingDirectory: { kind: 'workspaceless' } };
	}
}

class TestCustomizations extends TeenvaCustomizations {
	protected override readonly _messageWait: number = 200;
	protected override readonly _listWait: number = 10;
}

suite('TeenvaCustomizations', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let files: FileService;
	let manager: FakePluginManager;
	let enablement: FakeEnablement;
	let customizations: TeenvaCustomizations;
	let events: number;

	setup(() => {
		files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.inMemory, store.add(new InMemoryFileSystemProvider())));
		manager = new FakePluginManager();
		enablement = new FakeEnablement();
		customizations = store.add(new TestCustomizations(
			manager,
			enablement,
			new class extends mock<IAgentHostChatOwnershipService>() {
				override getChatOwner(): string { return 'teenva:/one'; }
			},
			files,
			new class extends mock<INativeEnvironmentService>() {
				override readonly userHome = URI.from({ scheme: Schemas.inMemory, path: '/home' });
			},
			new NullLogService(),
		));
		events = 0;
		store.add(customizations.onDidChange(() => events++));
	});

	/** Writes a plugin to the host's disk and returns what a window would send for it. */
	async function plugin(name: string, content: Record<string, string>, options: { nonce?: string; loose?: 'standalone' | 'synced' } = {}): Promise<ClientPluginCustomization> {
		const nonce = options.nonce ?? 'v1';
		const uri = URI.from({ scheme: options.loose ? SYNCED_CUSTOMIZATION_SCHEME : 'file', path: `/source/${name}` }).toString();
		const dir = URI.from({ scheme: Schemas.inMemory, path: `/host/${name}/${nonce}` });
		await files.createFolder(dir);
		for (const [path, text] of Object.entries(content)) {
			await files.writeFile(URI.joinPath(dir, path), VSBuffer.fromString(text));
		}
		manager.dirs.set(`${uri}@${nonce}`, dir);
		return {
			type: CustomizationType.Plugin, id: customizationId(uri), uri, name, nonce,
			...(options.loose === 'standalone' ? { _meta: toClientPluginStandaloneMeta() } : {}),
		};
	}

	function client(refs: readonly ClientPluginCustomization[], clientId = 'window', tools: readonly string[] = []): IActiveClient {
		return { clientId, displayName: undefined, tools: tools.map(name => ({ name })), customizations: refs };
	}

	function resolve(refs: readonly ClientPluginCustomization[], prompt = 'hello', agent?: string): Promise<ITeenvaChatCustomizations> {
		return customizations.resolve({ chat: CHAT, clients: [client(refs)], agent: agent ? { uri: agent } : undefined, prompt });
	}

	function hostFile(name: string, path: string, nonce = 'v1'): string {
		return URI.from({ scheme: Schemas.inMemory, path: `/host/${name}/${nonce}/${path}` }).toString();
	}

	const skill = (name: string, body: string, extra = '') => `---\nname: ${name}\ndescription: About ${name}\n${extra}---\n\n${body}\n`;

	test('maps skills', async () => {
		const result = await resolve([await plugin('p', {
			'skills/ship/SKILL.md': skill('ship', 'Ship it.'),
			'skills/secret/SKILL.md': skill('secret', 'Only by hand.', 'disable-model-invocation: true\n'),
		})]);
		assert.deepStrictEqual(result.skills.map(({ name, description, body, userInvokedOnly }) => ({ name, description, body, userInvokedOnly })), [
			{ name: 'secret', description: 'About secret', body: 'Only by hand.', userInvokedOnly: true },
			{ name: 'ship', description: 'About ship', body: 'Ship it.', userInvokedOnly: undefined },
		]);
		assert.ok(result.skills[1].source?.endsWith('SKILL.md'));
		assert.deepStrictEqual(result.problems, []);
	});

	test('finds the skills the user calls', async () => {
		const loose = await plugin('loose', {
			'skills/ship/SKILL.md': skill('ship', 'LOOSE'),
			'skills/ship-all/SKILL.md': skill('ship-all', 'ALL'),
			'skills/hidden/SKILL.md': skill('hidden', 'HIDDEN', 'user-invocable: false\n'),
		}, { loose: 'standalone' });
		const real = await plugin('tools', { 'skills/ship/SKILL.md': skill('ship', 'PLUGIN') });
		const invoked = async (prompt: string) => (await resolve([loose, real], prompt)).invokedSkills;
		assert.deepStrictEqual(await invoked('/ship the change'), ['ship']);
		assert.deepStrictEqual(await invoked('please use\n/ship-all'), ['ship-all']);
		assert.deepStrictEqual(await invoked('see src/ship and http://x/ship'), []);
		assert.deepStrictEqual(await invoked('/shipping'), []);
		assert.deepStrictEqual(await invoked('/hidden'), []);

		const byPlugin = await resolve([loose, real], '/tools:ship now');
		assert.deepStrictEqual(byPlugin.invokedSkills, ['ship']);
		assert.strictEqual(byPlugin.skills.find(item => item.name === 'ship')?.body, 'PLUGIN');
	});

	test('maps rules with and without a pattern', async () => {
		const result = await resolve([await plugin('p', {
			'rules/a.instructions.md': 'Plain text.',
			'rules/b.instructions.md': '---\napplyTo: "**"\n---\nEverywhere.',
			'rules/c.mdc': '---\nalwaysApply: true\nglobs: src/**\n---\nAlways.',
			'rules/d.instructions.md': '---\napplyTo: src/**/*.{ts,tsx}, docs/*.md\n---\nTyped.',
			'rules/e.mdc': '---\nname: optional\ndescription: When it fits\nalwaysApply: false\n---\nMaybe.',
		})]);
		assert.deepStrictEqual(result.rules, [
			'Source: rules/a.instructions.md\n\nPlain text.',
			'Source: rules/b.instructions.md\n\nEverywhere.',
			'Source: rules/c.mdc\n\nAlways.',
		]);
		assert.deepStrictEqual(result.globRules, [{ source: 'rules/d.instructions.md', globs: ['src/**/*.ts', 'src/**/*.tsx', 'docs/*.md'], body: 'Typed.' }]);
		assert.deepStrictEqual(result.skills.map(item => item.name), ['optional']);
	});

	test('cuts rules that are too long together', async () => {
		const result = await resolve([await plugin('p', { 'rules/a.mdc': 'a'.repeat(20_000), 'rules/b.mdc': 'b'.repeat(20_000), 'rules/c.mdc': 'c' })]);
		assert.strictEqual(result.rules.length, 2);
		assert.ok(result.rules.join('').length < 24_300);
		assert.ok(result.problems.some(problem => problem.includes('rules/b.mdc')));
	});

	test('finds the chosen agent, also by its place in the window and after an edit', async () => {
		const content = { 'agents/writer.agent.md': '---\nname: Writer\ndescription: Writes\ntools: [\'read\', \'edit\']\n---\nWrite docs.' };
		const ref = await plugin('p', content);
		const result = await resolve([ref], 'hello', hostFile('p', 'agents/writer.agent.md'));
		assert.strictEqual(result.customAgent?.name, 'Writer');
		assert.strictEqual(result.customAgent.instructions, 'Write docs.');
		assert.ok(result.customAgent.tools?.includes('edit') && result.customAgent.tools.includes('read_files'));
		assert.ok(!result.customAgent.tools?.includes('run_terminal'));
		assert.deepStrictEqual(result.problems, []);

		assert.strictEqual((await resolve([ref], 'hello', 'file:///source/p/agents/writer.agent.md')).customAgent?.name, 'Writer');
		const edited = await plugin('p', content, { nonce: 'v2' });
		assert.strictEqual((await resolve([edited], 'hello', hostFile('p', 'agents/writer.agent.md', 'v1'))).customAgent?.name, 'Writer');
	});

	test('goes on without an agent that does not exist', async () => {
		const ref = await plugin('p', { 'skills/ship/SKILL.md': skill('ship', 'Ship it.') });
		for (let message = 0; message < 2; message++) {
			const result = await resolve([ref], 'hello', hostFile('p', 'agents/gone.agent.md'));
			assert.strictEqual(result.customAgent, undefined);
			assert.strictEqual(result.problems.length, 1);
			assert.strictEqual(result.skills.length, 1);
		}
	});

	test('allows only reading when no tool of the agent is known', async () => {
		const ref = await plugin('p', { 'agents/a.agent.md': '---\ntools: [\'teleport\']\n---\nGo.' });
		const result = await resolve([ref], 'hello', hostFile('p', 'agents/a.agent.md'));
		assert.ok(result.customAgent?.tools?.includes('read_files'));
		assert.ok(!result.customAgent?.tools?.some(name => ['edit', 'delete_file', 'run_terminal', 'task'].includes(name)));
		assert.strictEqual(result.problems.length, 1);
	});

	test('maps tool names', () => {
		const tools = (...names: string[]) => [...toLoopTools(names, [{ name: 'mcp_github_create_issue' }, { name: 'mcp_github_get_issue' }, { name: 'mcp_git_push' }]).tools ?? ['all']].sort();
		assert.deepStrictEqual(toLoopTools(undefined, []), { tools: undefined, known: true });
		assert.deepStrictEqual(toLoopTools([], []), { tools: undefined, known: true });
		assert.deepStrictEqual(tools('*'), ['all']);
		assert.deepStrictEqual(tools('Edit', 'Write'), ['delete_file', 'edit']);
		assert.deepStrictEqual(tools('Bash(git:*)', 'run_in_terminal', 'execute/runInTerminal'), ['run_terminal']);
		assert.deepStrictEqual(tools('search/codebase', 'Grep', '#fileSearch'), ['search']);
		assert.deepStrictEqual(tools('web'), ['fetch_url', 'web_search']);
		assert.deepStrictEqual(tools('WebFetch', 'web_search'), ['fetch_url', 'web_search']);
		assert.deepStrictEqual(tools('TodoWrite', 'todo'), ['todo_write']);
		assert.ok(tools('agent').includes('task'));
		assert.deepStrictEqual(tools('github/*'), ['mcp_github_create_issue', 'mcp_github_get_issue']);
		assert.deepStrictEqual(tools('git/*', 'mcp__github__get_issue'), ['mcp_git_push', 'mcp_github_get_issue']);
		// A tool of an unknown server must not open a built-in tool with the same name.
		assert.strictEqual(toLoopTools(['other/edit'], []).known, false);
	});

	test('expands choices in patterns', () => {
		assert.deepStrictEqual(expandBraces('{a,b}/*.{ts,js}'), ['a/*.ts', 'a/*.js', 'b/*.ts', 'b/*.js']);
		assert.deepStrictEqual(expandBraces('src/**'), ['src/**']);
	});

	test('leaves out what is turned off', async () => {
		const on = await plugin('on', { 'skills/a/SKILL.md': skill('a', 'A') });
		const offHere = await plugin('offHere', { 'skills/b/SKILL.md': skill('b', 'B'), 'agents/x.agent.md': 'X' });
		const offInWindow: ClientPluginCustomization = { ...await plugin('offInWindow', { 'rules/c.mdc': 'C' }), enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }] };
		enablement.off.add('offHere').add('offInWindow');
		const result = await resolve([on, offHere, offInWindow], 'hello', hostFile('offHere', 'agents/x.agent.md'));
		assert.deepStrictEqual(result.skills.map(item => item.name), ['a']);
		assert.deepStrictEqual(result.rules, []);
		assert.strictEqual(result.customAgent, undefined);

		const listed = await customizations.list(CHAT, [client([offHere])]);
		assert.deepStrictEqual(listed[0].type === CustomizationType.Plugin && listed[0].enablement, [{ kind: CustomizationEnablementKind.Session, enabled: false }]);
	});

	test('takes the first of two skills with one name: own files before plugins', async () => {
		const real = await plugin('real', { 'skills/ship/SKILL.md': skill('ship', 'PLUGIN') });
		const synced = await plugin('synced', { 'skills/ship/SKILL.md': skill('ship', 'SYNCED') }, { loose: 'synced' });
		const own = await plugin('own', { 'skills/ship/SKILL.md': skill('ship', 'OWN') }, { loose: 'standalone' });
		assert.deepStrictEqual((await resolve([real, synced, own])).skills.map(item => item.body), ['OWN']);
	});

	test('leaves out a file that is too large and says it once', async () => {
		const ref = await plugin('p', { 'skills/big/SKILL.md': skill('big', 'x'.repeat(210 * 1024)), 'skills/ok/SKILL.md': skill('ok', 'OK') });
		const first = await resolve([ref]);
		assert.deepStrictEqual(first.skills.map(item => item.name), ['ok']);
		assert.ok(first.problems.length === 1 && first.problems[0].includes('skills/big/SKILL.md'));
		assert.deepStrictEqual((await resolve([ref])).problems, []);
		const [listed] = await customizations.list(CHAT, [client([ref])]);
		assert.strictEqual(loadOf(listed)?.kind, CustomizationLoadStatus.Degraded);
		assert.deepStrictEqual(listed.children?.map(child => child.name), ['ok']);
	});

	(isWindows ? test.skip : test)('does not follow a link out of the plugin', async () => {
		const folder = await fs.mkdtemp(join(tmpdir(), 'teenva-customizations-'));
		try {
			store.add(files.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(new NullLogService()))));
			await fs.mkdir(join(folder, 'plugin', 'rules'), { recursive: true });
			await fs.writeFile(join(folder, 'secret.md'), 'SECRET');
			await fs.writeFile(join(folder, 'plugin', 'rules', 'good.mdc'), 'GOOD');
			await fs.symlink(join(folder, 'secret.md'), join(folder, 'plugin', 'rules', 'link.mdc'));
			await fs.symlink(join(folder, 'plugin', 'rules', 'good.mdc'), join(folder, 'plugin', 'rules', 'inside.mdc'));
			const ref = await plugin('p', {});
			manager.dirs.set(`${ref.uri}@v1`, URI.file(join(folder, 'plugin')));
			const result = await resolve([ref]);
			assert.deepStrictEqual(result.rules, ['Source: rules/good.mdc\n\nGOOD']);
			assert.ok(result.problems.some(problem => problem.includes('rules/link.mdc')));
			// The message names the file, but the file is not offered and its text is nowhere.
			const listed = await customizations.list(CHAT, [client([ref])]);
			assert.ok(!JSON.stringify(listed).includes('SECRET'));
			assert.ok(!JSON.stringify(listed.map(item => 'children' in item ? item.children : [])).includes('link.mdc'));
		} finally {
			await fs.rm(folder, { recursive: true, force: true });
		}
	});

	test('syncs each version once for all messages, chats and windows', async () => {
		const ref = await plugin('p', { 'skills/a/SKILL.md': skill('a', 'A') });
		const clients = [client([ref], 'one'), client([{ ...ref }], 'two')];
		const request = { chat: CHAT, clients, agent: undefined, prompt: '' };
		const [first] = await Promise.all([customizations.resolve(request), customizations.resolve(request), customizations.list(CHAT, clients)]);
		assert.strictEqual(first.skills.length, 1);
		assert.strictEqual((await customizations.list(CHAT, clients)).length, 1);
		await customizations.resolve({ ...request, chat: URI.parse('ahp-chat://two/default') });
		assert.deepStrictEqual(manager.synced, ['p@v1']);
		assert.strictEqual(events, 1);

		const edited = await plugin('p', { 'skills/b/SKILL.md': skill('b', 'B') }, { nonce: 'v2' });
		assert.deepStrictEqual((await resolve([edited])).skills.map(item => item.name), ['b']);
		assert.deepStrictEqual(manager.synced, ['p@v1', 'p@v2']);
		assert.strictEqual(events, 2);
	});

	test('goes on without a plugin that needs too long, and has it later', async () => {
		const ref = await plugin('slow', { 'skills/a/SKILL.md': skill('a', 'A'), 'agents/x.agent.md': 'X' });
		manager.gate = new DeferredPromise();
		const early = await resolve([ref], 'hello', hostFile('slow', 'agents/x.agent.md'));
		assert.deepStrictEqual(early.skills, []);
		assert.strictEqual(early.problems.length, 2);

		const [loading] = await customizations.list(CHAT, [client([ref])]);
		assert.strictEqual(loadOf(loading)?.kind, CustomizationLoadStatus.Loading);
		assert.strictEqual(loading.children, undefined);

		const changed = Event.toPromise(customizations.onDidChange);
		manager.gate.complete();
		await changed;
		assert.strictEqual((await resolve([ref])).skills.length, 1);
		assert.deepStrictEqual(manager.synced, ['slow@v1']);
	});

	test('lists the plugins with their parts and their state', async () => {
		const good = await plugin('good', { 'agents/x.agent.md': '---\nname: X\n---\nX', 'skills/a/SKILL.md': skill('a', 'A') });
		const withServers = await plugin('withServers', { '.mcp.json': '{"mcpServers":{"db":{"command":"db"}}}', 'rules/r.mdc': 'R' });
		await resolve([good, withServers]);
		const listed = await customizations.list(CHAT, [client([good, withServers])]);
		assert.deepStrictEqual(listed.map(item => ({ load: loadOf(item)?.kind, clientId: item.type === CustomizationType.Plugin && item.clientId, children: item.children?.map(child => child.type) })), [
			{ load: CustomizationLoadStatus.Loaded, clientId: 'window', children: [CustomizationType.Agent, CustomizationType.Skill] },
			{ load: CustomizationLoadStatus.Degraded, clientId: 'window', children: [CustomizationType.Rule] },
		]);
		const agent = listed[0].children![0];
		assert.strictEqual(agent.uri, hostFile('good', 'agents/x.agent.md'));
		assert.strictEqual(readCustomizationSourceUri(agent), 'file:///source/good/agents/x.agent.md');
	});

	test('reports a failed sync and does not repeat it at once', async () => {
		const ref = await plugin('broken', {});
		manager.error = 'no connection';
		const result = await resolve([ref]);
		assert.ok(result.problems.length === 1 && result.problems[0].includes('no connection'));
		const [listed] = await customizations.list(CHAT, [client([ref])]);
		assert.deepStrictEqual(loadOf(listed), { kind: CustomizationLoadStatus.Error, message: 'no connection' });
		assert.deepStrictEqual(manager.synced, ['broken@v1']);
		assert.strictEqual(events, 1);
	});
});
