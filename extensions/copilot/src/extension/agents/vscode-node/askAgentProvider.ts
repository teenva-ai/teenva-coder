/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ConfigKey, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { AGENT_FILE_EXTENSION } from '../../../platform/customInstructions/common/promptTypes';
import { Disposable } from '../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { AgentConfig, buildAgentMarkdown, DEFAULT_READ_TOOLS } from './agentTypes';
import { CachedAgentFileWriter } from './cachedAgentFileWriter';

/**
 * Base Ask agent configuration.
 * The Ask agent is read-only: it answers questions, explains code, and
 * provides information without modifying the workspace.
 */
const BASE_ASK_AGENT_CONFIG: AgentConfig = {
	name: 'Ask',
	description: 'Answers questions without making changes',
	argumentHint: 'Ask a question about your code or project',
	target: 'vscode',
	disableModelInvocation: true,
	agents: [],
	tools: [
		...DEFAULT_READ_TOOLS,
		'vscode.mermaid-markdown-features/renderMermaidDiagram',
	],
	body: '' // Generated dynamically in buildCustomizedConfig
};

/**
 * Provides the Ask agent dynamically with settings-based customization.
 *
 * The Ask agent is a read-only conversational mode for answering questions,
 * explaining code, and researching topics without making any edits to the
 * workspace. It uses an embedded configuration and generates .agent.md content
 * with settings-based customization (additional tools and model override).
 */
export class AskAgentProvider extends Disposable implements vscode.ChatCustomAgentProvider {
	readonly label = vscode.l10n.t('Ask Agent');

	private static readonly CACHE_DIR = 'ask-agent';
	private static readonly AGENT_FILENAME = `Ask${AGENT_FILE_EXTENSION}`;

	private readonly _onDidChangeCustomAgents = this._register(new vscode.EventEmitter<void>());
	readonly onDidChangeCustomAgents = this._onDidChangeCustomAgents.event;
	private readonly _cacheFileWriter: CachedAgentFileWriter;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._cacheFileWriter = instantiationService.createInstance(CachedAgentFileWriter, AskAgentProvider.CACHE_DIR, AskAgentProvider.AGENT_FILENAME, 'AskAgentProvider');

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ConfigKey.AskAgentAdditionalTools.fullyQualifiedId) ||
				e.affectsConfiguration(ConfigKey.AskAgentModel.fullyQualifiedId)) {
				this._onDidChangeCustomAgents.fire();
			}
		}));
	}

	async provideCustomAgents(
		_context: unknown,
		_token: vscode.CancellationToken
	): Promise<vscode.ChatResource[]> {
		const config = this._buildCustomizedConfig();
		const content = buildAgentMarkdown(config);
		const fileUri = await this._cacheFileWriter.write(content);
		return [{ uri: fileUri, sessionTypes: ['local'] }];
	}

	static buildAgentBody(): string {
		return `Give the answer first, then only the detail it needs.

- When the answer depends on this project, search and read the code before you answer. Stop when you have enough to answer. A general programming question needs no search.
- Name the files and symbols your answer relies on.
- Show a short code example in your reply when it helps.
- Use #tool:vscode/askQuestions only when the question can mean different things and the answer would change. Otherwise state your assumption and answer.
- Say plainly what you could not confirm.`;
	}

	private _buildCustomizedConfig(): AgentConfig {
		const additionalTools = this._configurationService.getConfig(ConfigKey.AskAgentAdditionalTools);
		const modelOverride = this._configurationService.getConfig(ConfigKey.AskAgentModel);

		// Collect tools to add
		const toolsToAdd: string[] = [...additionalTools];

		// Always include askQuestions tool (now provided by core)
		toolsToAdd.push('vscode/askQuestions');

		// Merge additional tools (deduplicated)
		const tools = toolsToAdd.length > 0
			? [...new Set([...BASE_ASK_AGENT_CONFIG.tools, ...toolsToAdd])]
			: [...BASE_ASK_AGENT_CONFIG.tools];

		return {
			...BASE_ASK_AGENT_CONFIG,
			tools,
			body: AskAgentProvider.buildAgentBody(),
			...(modelOverride ? { model: modelOverride } : {}),
		};
	}
}
