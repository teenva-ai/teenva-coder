/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ConfigKey, IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { AGENT_FILE_EXTENSION } from '../../../platform/customInstructions/common/promptTypes';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { Disposable } from '../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { AgentConfig, AgentHandoff, buildAgentMarkdown, DEFAULT_READ_TOOLS } from './agentTypes';
import { CachedAgentFileWriter } from './cachedAgentFileWriter';

/**
 * Base Plan agent configuration - embedded from Plan.agent.md
 * This avoids runtime file loading and YAML parsing dependencies.
 */
const BASE_PLAN_AGENT_CONFIG: AgentConfig = {
	name: 'Plan',
	description: 'Researches and outlines multi-step plans',
	argumentHint: 'Outline the goal or problem to research',
	target: 'vscode',
	disableModelInvocation: true,
	tools: [
		...DEFAULT_READ_TOOLS,
	],
	handoffs: [], // Handoffs are generated dynamically in buildCustomizedConfig
	body: '' // Body is generated dynamically in buildCustomizedConfig
};

/**
 * Provides the Plan agent dynamically with settings-based customization.
 *
 * This provider uses an embedded configuration and generates .agent.md content
 * with settings-based customization (additional tools and model override).
 * No external file loading or YAML parsing dependencies required.
 */
export class PlanAgentProvider extends Disposable implements vscode.ChatCustomAgentProvider {
	readonly label = vscode.l10n.t('Plan Agent');

	private static readonly CACHE_DIR = 'plan-agent';
	private static readonly AGENT_FILENAME = `Plan${AGENT_FILE_EXTENSION}`;

	private readonly _onDidChangeCustomAgents = this._register(new vscode.EventEmitter<void>());
	readonly onDidChangeCustomAgents = this._onDidChangeCustomAgents.event;
	private readonly _cacheFileWriter: CachedAgentFileWriter;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IExperimentationService private readonly experimentationService: IExperimentationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._cacheFileWriter = instantiationService.createInstance(CachedAgentFileWriter, PlanAgentProvider.CACHE_DIR, PlanAgentProvider.AGENT_FILENAME, 'PlanAgentProvider');

		// Listen for settings changes to refresh agents
		// Note: When settings change, we fire onDidChangeCustomAgents which causes VS Code to re-fetch
		// the agent definition. However, handoff buttons already rendered may not work as
		// these capture the model at render time.
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ConfigKey.PlanAgentAdditionalTools.fullyQualifiedId) ||
				e.affectsConfiguration(ConfigKey.Deprecated.PlanAgentModel.fullyQualifiedId) ||
				e.affectsConfiguration('chat.planAgent.defaultModel') ||
				e.affectsConfiguration(ConfigKey.ImplementAgentModel.fullyQualifiedId) ||
				e.affectsConfiguration(ConfigKey.ExploreAgentEnabled.fullyQualifiedId) ||
				e.affectsConfiguration(ConfigKey.Advanced.SearchSubagentToolEnabled.fullyQualifiedId)) {
				this._onDidChangeCustomAgents.fire();
			}
		}));
	}

	async provideCustomAgents(
		_context: unknown,
		_token: vscode.CancellationToken
	): Promise<vscode.ChatResource[]> {
		// Build config with settings-based customization
		const config = this.buildCustomizedConfig();

		// Generate .agent.md content
		const content = buildAgentMarkdown(config);

		// Write to cache file and return URI
		const fileUri = await this._cacheFileWriter.write(content);
		return [{ uri: fileUri, sessionTypes: ['local'] }];
	}

	static buildAgentBody(exploreEnabled: boolean, searchSubagentEnabled: boolean): string {
		let discoverySection: string;
		if (exploreEnabled) {
			discoverySection = `For a small task, search and read the code yourself. Run the *Explore* subagent only when the task covers several areas or you cannot tell where the code is. Ask it one precise question. For independent areas, start one per area in the same turn, 3 at most.`;
		} else if (searchSubagentEnabled) {
			discoverySection = `For a small task, search and read the code yourself. Use #tool:searchSubagent only when the task covers several areas or you cannot tell where the code is. Ask it one precise question.`;
		} else {
			discoverySection = `Search the codebase to gather context, and read the files the plan will change.`;
		}

		return `Plan the work and stop there. Do not edit files or start the implementation.

## 1. Research

${discoverySection}

Look for existing code the plan can reuse. Stop when you can name the files to change.

## 2. Ask, if needed

Use #tool:vscode/askQuestions only when the answer changes the plan and cannot be found in the workspace. Ask before you write the plan. For smaller unknowns, state your assumption in the plan.

## 3. Write the plan

Show the full plan in your reply as normal Markdown, in this format:

\`\`\`markdown
## Plan: {short title}

{One or two sentences: what will change, why, and the chosen approach.}

**Steps**
1. {One concrete change, with the full file path and the function or symbol. Name the step it depends on, if any.}

**Verification**
1. {The test, command or manual check that shows the change works.}

**Risks**
- {What could break, and how the plan handles it.}

**Decisions**
- {Assumptions made, and what is left out.}
\`\`\`

Keep each step to one change. Group the steps into named phases when the plan is long. Leave out Risks or Decisions when there is nothing to say. Describe the changes in words, without code blocks.

## 4. Revise

When the user asks for a change, show the full updated plan. When they ask a question, answer it. When they approve, tell them to select Start Implementation.`;
	}

	private buildCustomizedConfig(): AgentConfig {
		const additionalTools = this.configurationService.getConfig(ConfigKey.PlanAgentAdditionalTools);
		const isExploreEnabled = this.configurationService.getExperimentBasedConfig(ConfigKey.ExploreAgentEnabled, this.experimentationService);
		const isSearchSubagentEnabled = this.configurationService.getExperimentBasedConfig(ConfigKey.Advanced.SearchSubagentToolEnabled, this.experimentationService);
		const coreDefaultModel = this.configurationService.getNonExtensionConfig<string>('chat.planAgent.defaultModel');
		const modelOverride = coreDefaultModel || this.configurationService.getConfig(ConfigKey.Deprecated.PlanAgentModel);

		const implementAgentModelOverride = this.configurationService.getConfig(ConfigKey.ImplementAgentModel);

		// Build handoffs dynamically with model override
		const startImplementationHandoff: AgentHandoff = {
			label: 'Start Implementation',
			agent: 'agent',
			prompt: 'Start implementation',
			send: true,
			...(implementAgentModelOverride ? { model: implementAgentModelOverride } : {})
		};

		const openInEditorHandoff: AgentHandoff = {
			label: 'Open in Editor',
			agent: 'agent',
			prompt: '#createFile the plan as is into an untitled file (`untitled:plan-${camelCaseName}.prompt.md` without frontmatter) for further refinement.',
			showContinueOn: false,
			send: true
		};

		// Collect tools to add
		const toolsToAdd: string[] = [...additionalTools];

		// Always include askQuestions tool (now provided by core)
		toolsToAdd.push('vscode/askQuestions');

		// When explore agent is enabled, include the 'agent' tool to allow sub-agent calls
		if (isExploreEnabled) {
			toolsToAdd.push('agent');
		}

		// Merge additional tools (deduplicated)
		const tools = toolsToAdd.length > 0
			? [...new Set([...BASE_PLAN_AGENT_CONFIG.tools, ...toolsToAdd])]
			: [...BASE_PLAN_AGENT_CONFIG.tools];

		// Start with base config
		return {
			...BASE_PLAN_AGENT_CONFIG,
			// When explore agent is enabled, allow the Explore subagent
			...(isExploreEnabled ? { agents: ['Explore'] } : {}),
			tools,
			handoffs: [startImplementationHandoff, openInEditorHandoff, ...(BASE_PLAN_AGENT_CONFIG.handoffs ?? [])],
			body: PlanAgentProvider.buildAgentBody(isExploreEnabled, isSearchSubagentEnabled),
			...(modelOverride ? { model: modelOverride } : {}),
		};
	}
}
