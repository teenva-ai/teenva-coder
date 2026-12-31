/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type IAgent, type IAgentChatContext } from '../common/agent.js';
import type { SessionMode } from '../common/agentHostSchema.js';
import type { IAgentProviderTurnTelemetryContext } from '../common/agentHostTelemetry.js';
import { readAgentModelByokIdentifier } from '../common/agentModelByokMeta.js';
import { SessionConfigKey } from '../common/sessionConfigKeys.js';
import type { SessionConfigState, URI as ProtocolURI, ModelSelection } from '../common/state/sessionState.js';
import { URI } from '../../../base/common/uri.js';
import { type AgentHostModelSelectionKind, type AgentHostModelTelemetryKind } from './agentHostTelemetryReporter.js';

export interface IAgentHostTurnTelemetryContext {
	readonly model: string | undefined;
	readonly modelTelemetryKind: AgentHostModelTelemetryKind | undefined;
	readonly modelSelectionKind: AgentHostModelSelectionKind;
	readonly permissionLevel: string | undefined;
	readonly interactionMode: SessionMode | undefined;
}

export function captureProviderTurnTelemetryContext(_agent: IAgent): IAgentProviderTurnTelemetryContext | undefined {
	return undefined;
}

export function getConfiguredSessionMode(config: SessionConfigState | undefined): SessionMode | undefined {
	const value = config?.values[SessionConfigKey.Mode] ?? config?.schema.properties[SessionConfigKey.Mode]?.default;
	switch (value) {
		case 'interactive':
		case 'ask':
		case 'plan':
		case 'autopilot':
			return value;
		default:
			return undefined;
	}
}

/**
 * The model a turn's message selects for its chat, or `undefined` when the chat keeps its current one: a chat whose
 * agent is not its session's ignores a model that agent does not offer. Older clients, unaware of a chat's own agent,
 * offer the session agent's models. A same-agent chat, or an agent whose model list is not known, takes the model as is.
 */
export function getApplicableTurnModel<T extends { readonly id: string }>(agent: IAgent, sessionProvider: string | undefined, model: T | undefined): T | undefined {
	if (model === undefined || sessionProvider === undefined || agent.id === sessionProvider) {
		return model;
	}
	const models = agent.models.get();
	return models.length === 0 || models.some(candidate => candidate.id === model.id) ? model : undefined;
}

/** `config` is the chat's effective config, which may set its own approvals and mode. */
export function getTurnTelemetryContext(agent: IAgent, chat: ProtocolURI, context: IAgentChatContext, config: SessionConfigState | undefined, selection: ModelSelection | undefined): IAgentHostTurnTelemetryContext {
	const permissionValue = config?.values[SessionConfigKey.AutoApprove];
	const permissionLevel = typeof permissionValue === 'string' ? permissionValue : undefined;
	const interactionMode = getConfiguredSessionMode(config);
	const modelId = selection?.id;
	const effectiveSelection = selection ?? agent.chats.getModel?.(URI.parse(chat), context);
	const effectiveModelId = effectiveSelection?.id;
	const modelSelectionKind = getModelSelectionKind(modelId, effectiveModelId);
	const modelContext = effectiveModelId === undefined || (modelId === undefined && effectiveModelId === 'auto')
		? { model: undefined, modelTelemetryKind: undefined }
		: getModelTelemetryContext(agent, effectiveModelId);
	return { ...modelContext, modelSelectionKind, permissionLevel, interactionMode };
}

function getModelSelectionKind(modelId: string | undefined, effectiveModelId = modelId): AgentHostModelSelectionKind {
	if (effectiveModelId === 'auto') {
		return 'auto';
	}
	return modelId === undefined ? 'default' : 'explicit';
}

export function getModelTelemetryContext(agent: IAgent, modelId: string): { model: string; modelTelemetryKind: AgentHostModelTelemetryKind } {
	const model = agent.models.get().find(model => model.id === modelId);
	let modelTelemetryKind: AgentHostModelTelemetryKind;
	if (modelId === 'auto') {
		modelTelemetryKind = 'trusted';
	} else if (model === undefined) {
		modelTelemetryKind = 'unknown';
	} else {
		// A registered model source's models are the user's own, like window BYOK models.
		modelTelemetryKind = readAgentModelByokIdentifier(model) === undefined && model.modelSourceId === undefined ? 'trusted' : 'byok';
	}
	return { model: modelId, modelTelemetryKind };
}
