/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, isEqual, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { IFileService } from '../../../files/common/files.js';
import { ILogService } from '../../../log/common/log.js';
import type { IActiveClient } from '../../common/agent.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../common/agentHostCustomizationUri.js';
import { AGENT_HOST_FILE_SCHEME, IAgentPluginManager } from '../../common/agentPluginManager.js';
import { isCustomizationEnabled } from '../../common/customizationEnablement.js';
import { withCustomizationSourceUri } from '../../common/meta/agentCustomizationMeta.js';
import { isClientPluginStandalone } from '../../common/meta/clientPluginCustomizationMeta.js';
import { CustomizationLoadStatus, CustomizationType } from '../../common/state/protocol/state.js';
import type { ClientPluginCustomization, Customization, PluginCustomization } from '../../common/state/sessionState.js';
import { IAgentHostChatOwnershipService } from '../agentHostChatOwnershipService.js';
import { IAgentHostCustomizationEnablementService } from '../agentHostCustomizationEnablementService.js';
import { resolveCustomizationEnablement } from '../shared/customizationEnablementGate.js';
import type { ITeenvaChatCustomizations, ITeenvaCustomizationRequest, ITeenvaCustomizations } from './teenvaFeatures.js';
import { cut, readTeenvaPlugin, toLoopTools, type ITeenvaPlugin, type ITeenvaPluginRule, type ITeenvaPluginSkill } from './teenvaPluginReader.js';
import type { ITeenvaCustomAgent, ITeenvaSkill } from './teenvaRuntime.js';

const MAX_SKILLS = 200;
const MAX_RULES = 24_000;
/** After a failed sync, wait this long before the next try. */
const RETRY_AFTER = 10_000;
/** A plugin version that no chat asked for in this time is dropped from memory. */
const KEEP_FOR = 60 * 60 * 1000;

/** One version of one plugin. All windows and chats that bring it share this entry. */
interface IEntry {
	loading: Promise<void> | undefined;
	plugin: ITeenvaPlugin | undefined;
	error: string | undefined;
	endedAt: number;
	usedAt: number;
}

interface ISource {
	readonly clientId: string;
	readonly ref: ClientPluginCustomization;
	readonly entry: IEntry;
}

/** Copies the customizations of the windows to this host, reads them, and gives them to the agent loop. */
export class TeenvaCustomizations extends Disposable implements ITeenvaCustomizations {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	/** By URI and nonce. */
	private readonly _entries = new Map<string, IEntry>();
	/** Without a nonce nothing tells two versions apart, so each published object has its own entry. */
	private readonly _entriesWithoutNonce = new WeakMap<ClientPluginCustomization, IEntry>();
	/** Problems with single files that a chat has shown already. They would repeat with every message. */
	private readonly _shown = new Map<string, Set<string>>();

	/** How long a message waits for a sync. */
	protected readonly _messageWait: number = 10_000;
	/** How long the window waits for the list before it gets the loading state. */
	protected readonly _listWait: number = 1_000;

	constructor(
		@IAgentPluginManager private readonly _pluginManager: IAgentPluginManager,
		@IAgentHostCustomizationEnablementService private readonly _enablement: IAgentHostCustomizationEnablementService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IFileService private readonly _fileService: IFileService,
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	async resolve(request: ITeenvaCustomizationRequest): Promise<ITeenvaChatCustomizations> {
		try {
			return await this._resolve(request);
		} catch (error) {
			this._logService.error('[Teenva] Could not load the customizations', error);
			return {
				skills: [], invokedSkills: [], rules: [], globRules: [], customAgent: undefined,
				problems: [localize('teenva.customizationsFailed', "Your skills, agents and rules could not be loaded: {0}", errorText(error))],
			};
		}
	}

	async list(chat: URI, clients: readonly IActiveClient[]): Promise<readonly Customization[]> {
		const sources = this._sources(clients);
		await this._wait(chat, sources, this._listWait);
		return this._describe(chat, sources);
	}

	private async _resolve(request: ITeenvaCustomizationRequest): Promise<ITeenvaChatCustomizations> {
		const sources = this._sources(request.clients);
		await this._wait(request.chat, sources, this._messageWait);
		const enabled = new Set(this._describe(request.chat, sources).filter(item => item.type === CustomizationType.Plugin && isCustomizationEnabled(item)).map(item => item.id));
		const active = sources.filter(source => enabled.has(source.ref.id)).sort((a, b) => rank(a.ref) - rank(b.ref));

		const problems: string[] = [];
		const fileProblems: string[] = [];
		for (const { ref, entry } of active) {
			if (entry.plugin) {
				fileProblems.push(...entry.plugin.problems);
			} else if (entry.loading) {
				problems.push(localize('teenva.stillLoading', "{0} is still loading, so this message goes on without it.", ref.name));
			} else if (entry.error) {
				fileProblems.push(localize('teenva.loadFailed', "{0} could not be loaded: {1}", ref.name, entry.error));
			}
		}

		const { skills, invokedSkills } = collectSkills(active, request.prompt);
		const allRules = dedupe(active.flatMap(source => source.entry.plugin?.rules ?? []));
		const rules = fitRules(allRules.filter(rule => !rule.globs), fileProblems);
		const globRules = fitRules(allRules.filter(rule => rule.globs), fileProblems);
		const customAgent = request.agent ? this._findAgent(request.agent.uri, active, request.clients, problems) : undefined;

		return {
			skills,
			invokedSkills,
			rules: rules.map(rule => `Source: ${rule.source}\n\n${rule.body}`),
			globRules: globRules.map(rule => ({ source: rule.source, globs: rule.globs ?? [], body: rule.body })),
			customAgent,
			problems: [...problems, ...this._firstTime(request.chat, fileProblems)],
		};
	}

	// #region Sync

	/** One source for each plugin, also when several windows bring it. Starts the syncs that are missing. */
	private _sources(clients: readonly IActiveClient[]): ISource[] {
		const sources = new Map<string, ISource>();
		for (const client of clients) {
			for (const ref of client.customizations) {
				if (!sources.has(ref.uri)) {
					sources.set(ref.uri, { clientId: client.clientId, ref, entry: this._entry(client.clientId, ref) });
				}
			}
		}
		return [...sources.values()];
	}

	private _entry(clientId: string, ref: ClientPluginCustomization): IEntry {
		const now = Date.now();
		const key = `${ref.uri}\n${ref.nonce}`;
		let entry = ref.nonce ? this._entries.get(key) : this._entriesWithoutNonce.get(ref);
		if (!entry) {
			entry = { loading: undefined, plugin: undefined, error: undefined, endedAt: 0, usedAt: now };
			if (ref.nonce) {
				this._dropUnused(now);
				this._entries.set(key, entry);
			} else {
				this._entriesWithoutNonce.set(ref, entry);
			}
		}
		entry.usedAt = now;
		if (!entry.plugin && !entry.loading && now - entry.endedAt >= RETRY_AFTER) {
			entry.loading = this._load(entry, clientId, ref);
		}
		return entry;
	}

	/** Never rejects. Fires only when the result is new, so a window that asks again after the event does not start a loop. */
	private async _load(entry: IEntry, clientId: string, ref: ClientPluginCustomization): Promise<void> {
		const before = entry.error;
		try {
			const [synced] = await this._pluginManager.syncCustomizations(clientId, [ref]);
			if (!synced?.pluginDir) {
				const load = synced?.customization.load;
				throw new Error(load?.kind === CustomizationLoadStatus.Error ? load.message : localize('teenva.notCopied', "the window did not send its files"));
			}
			entry.plugin = await readTeenvaPlugin(synced.pluginDir, this._fileService, this._environmentService.userHome);
			entry.error = undefined;
		} catch (error) {
			this._logService.warn(`[Teenva] Could not load ${ref.uri}`, error);
			entry.error = errorText(error);
		}
		entry.loading = undefined;
		entry.endedAt = Date.now();
		if (!this._store.isDisposed && (entry.plugin || entry.error !== before)) {
			this._onDidChange.fire();
		}
	}

	private _dropUnused(now: number): void {
		for (const [key, entry] of this._entries) {
			if (!entry.loading && now - entry.usedAt > KEEP_FOR) {
				this._entries.delete(key);
			}
		}
	}

	private async _wait(chat: URI, sources: readonly ISource[], time: number): Promise<void> {
		const session = this._chatOwnership.getChatOwner(chat.toString());
		const pending: Promise<unknown>[] = sources.flatMap(source => source.entry.loading ?? []);
		if (session && sources.length) {
			// The user's on/off choices are known only after this.
			pending.push(this._enablement.initializeSession(session).catch(error => this._logService.warn('[Teenva] Could not read which customizations are on', error)));
		}
		if (pending.length) {
			await raceTimeout(Promise.all(pending), time);
		}
	}

	// #endregion

	/** The state of each plugin for the window, with the user's on/off choices. */
	private _describe(chat: URI, sources: readonly ISource[]): readonly Customization[] {
		const customizations = sources.map(({ clientId, ref, entry }): PluginCustomization => {
			const base = { ...ref, clientId };
			if (!entry.plugin) {
				// Without `children` the window knows that the content is not known yet. An error stays until a new try has a result.
				return { ...base, load: entry.error ? { kind: CustomizationLoadStatus.Error, message: entry.error } : { kind: CustomizationLoadStatus.Loading } };
			}
			const { dir, children, problems, hasHooksOrServers } = entry.plugin;
			const notes = [...problems];
			if (hasHooksOrServers && !isLooseFiles(ref)) {
				notes.push(localize('teenva.hooksNotSupported', "The hooks and MCP servers of this plugin are not used."));
			}
			const source = URI.parse(ref.uri);
			return {
				...base,
				load: notes.length ? { kind: CustomizationLoadStatus.Degraded, message: notes.join('\n') } : { kind: CustomizationLoadStatus.Loaded },
				// The picker finds the chosen agent by the place where the window has the file.
				children: children.map(child => withCustomizationSourceUri(child, dir, source)),
			};
		});
		const session = this._chatOwnership.getChatOwner(chat.toString());
		return session
			? resolveCustomizationEnablement(this._enablement, URI.parse(session), customizations, undefined, new Map(sources.map(({ ref }) => [ref.uri, ref]))).customizations
			: customizations;
	}

	private _findAgent(selected: string, sources: readonly ISource[], clients: readonly IActiveClient[], problems: string[]): ITeenvaCustomAgent | undefined {
		const uri = URI.parse(selected);
		const all = sources.flatMap(({ ref, entry }) => (entry.plugin?.agents ?? []).map(agent => ({ agent, ref, path: relativePath(entry.plugin!.dir, agent.uri), dir: entry.plugin!.dir })));
		const found = all.find(({ agent }) => isEqual(agent.uri, uri))
			?? all.find(({ ref, path }) => path && isEqual(URI.joinPath(URI.parse(ref.uri), path), uri))
			// The URI holds the version of the plugin, so it is old after an edit. The rest of the path stays the same.
			?? all.find(({ ref, path, dir }) => path && URI.parse(ref.uri).scheme !== AGENT_HOST_FILE_SCHEME && relativePath(dirname(dir), uri)?.split('/').slice(1).join('/') === path);
		if (!found) {
			problems.push(sources.some(source => source.entry.loading)
				? localize('teenva.agentLoading', "The chosen agent is still loading, so this message goes on without it.")
				: localize('teenva.agentMissing', "The chosen agent no longer exists or is turned off, so this message goes on without it."));
			return undefined;
		}
		const { tools, known } = toLoopTools(found.agent.tools, clients.flatMap(client => client.tools));
		if (!known) {
			problems.push(localize('teenva.agentToolsUnknown', "None of the tools of the agent {0} is known here, so it can only read.", found.agent.name));
		}
		return { name: found.agent.name, instructions: found.agent.instructions, ...(tools ? { tools } : {}) };
	}

	private _firstTime(chat: URI, problems: readonly string[]): string[] {
		const key = chat.toString();
		const shown = this._shown.get(key) ?? new Set<string>();
		const fresh = [...new Set(problems)].filter(problem => !shown.has(problem));
		if (fresh.length) {
			fresh.forEach(problem => shown.add(problem));
			this._shown.set(key, shown);
		}
		return fresh;
	}
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The window packs files that belong to no plugin into bundles of its own. */
function isLooseFiles(ref: ClientPluginCustomization): boolean {
	return isClientPluginStandalone(ref) || URI.parse(ref.uri).scheme === SYNCED_CUSTOMIZATION_SCHEME;
}

/** The user's own skills and agents win over the other loose files, and those win over plugins. */
function rank(ref: ClientPluginCustomization): number {
	return isClientPluginStandalone(ref) ? 0 : isLooseFiles(ref) ? 1 : 2;
}

function collectSkills(sources: readonly ISource[], prompt: string): { skills: ITeenvaSkill[]; invokedSkills: string[] } {
	const byName = new Map<string, ITeenvaPluginSkill>();
	const invoked = new Set<string>();
	for (const { ref, entry } of sources) {
		for (const skill of entry.plugin?.skills ?? []) {
			// The window writes `/plugin:skill` for the skills of a plugin. The user means exactly this one then.
			const calledWithPlugin = skill.userCanCall && isCalled(prompt, `/${ref.name}:${skill.name}`);
			if (calledWithPlugin || (!byName.has(skill.name) && byName.size < MAX_SKILLS)) {
				byName.set(skill.name, skill);
			}
			if (calledWithPlugin) {
				invoked.add(skill.name);
			}
		}
	}
	const skills: ITeenvaSkill[] = [];
	for (const { userCanCall, ...skill } of byName.values()) {
		skills.push(skill);
		if (userCanCall && isCalled(prompt, `/${skill.name}`)) {
			invoked.add(skill.name);
		}
	}
	return { skills, invokedSkills: [...invoked] };
}

/** True when the command stands alone: at the start or after a space, and before a space or the end. */
function isCalled(prompt: string, command: string): boolean {
	for (let at = prompt.indexOf(command); at !== -1; at = prompt.indexOf(command, at + 1)) {
		if (/^\s?$/.test(prompt.charAt(at - 1)) && /^\s?$/.test(prompt.charAt(at + command.length))) {
			return true;
		}
	}
	return false;
}

function dedupe(rules: readonly ITeenvaPluginRule[]): ITeenvaPluginRule[] {
	const seen = new Set<string>();
	return rules.filter(rule => {
		const key = `${rule.globs?.join() ?? ''}\n${rule.body}`;
		return !seen.has(key) && seen.add(key);
	});
}

/** Keeps the rules that fit into the limit. The last one may be cut. */
function fitRules(rules: readonly ITeenvaPluginRule[], problems: string[]): ITeenvaPluginRule[] {
	const kept: ITeenvaPluginRule[] = [];
	let left = MAX_RULES;
	for (const rule of rules) {
		if (rule.body.length > left) {
			problems.push(localize('teenva.rulesCut', "Your rules are longer than {0} characters. {1} and what follows is cut.", MAX_RULES, rule.source));
			if (left > 0) {
				kept.push({ ...rule, body: cut(rule.body, left) });
			}
			break;
		}
		left -= rule.body.length;
		kept.push(rule);
	}
	return kept;
}
