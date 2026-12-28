/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { Event } from '../../../base/common/event.js';
import { vArray, vBoolean, vLiteral, vNumber, vObj, vObjAny, vOptionalProp, vString, vUnchecked, vUnion, type ValidatorType } from '../../../base/common/validation.js';
import { createDecorator, type IInstantiationService } from '../../instantiation/common/instantiation.js';
import type { IByokLmChatRequest, IByokLmChatResult, IByokLmInputItem, IByokLmModelInfo, IByokLmOutputItem, IByokLmStreamDelta, IByokLmTool } from './agentHostByokLm.js';
import type { InitializeParams, InitializeResult, ReconnectParams } from './state/protocol/common/commands.js';

/*
 * The user's own models for an agent host on another machine. The model and its API key stay in the client's window:
 * the host sends a request with prompts and tools, and the client answers with the model's output.
 *
 * A client advertises `vscode.clientByokLm` in `initialize` and `reconnect`, and the host confirms it in its `initialize`
 * result. A host never asks a client without the capability, and a client sends nothing to a host that did not confirm it.
 */

export const AgentHostClientByokLmCapabilityMetaKey = 'vscode.clientByokLm';

export function supportsAgentHostClientByokLm(params: InitializeParams | ReconnectParams): boolean {
	return params._meta?.[AgentHostClientByokLmCapabilityMetaKey] === true;
}

/** Whether the host uses this client's models, confirming the capability the client advertised. */
export function servesAgentHostClientByokLm(result: InitializeResult | undefined): boolean {
	return result?._meta?.[AgentHostClientByokLmCapabilityMetaKey] === true;
}

/** Host → client: runs one model request. Answered when the model is done; deltas with the same `requestId` come before. */
export const ClientByokLmChatExtensionMethod = 'vscode/byokLm/chat';
export const clientByokLmChatParamsValidator = vObj({
	requestId: vString(),
	request: vObj({
		vendor: vString(),
		modelId: vString(),
		instructions: vOptionalProp(vString()),
		input: vArray(vUnchecked<IByokLmInputItem>()),
		tools: vOptionalProp(vArray(vUnchecked<IByokLmTool>())),
		previousResponseId: vOptionalProp(vString()),
		reasoningEffort: vOptionalProp(vString()),
		modelOptions: vOptionalProp(vObjAny()),
	}),
});
export type ClientByokLmChatParams = { readonly requestId: string; readonly request: Omit<IByokLmChatRequest, 'requestId'> };
export const clientByokLmChatResultValidator = vObj({
	output: vArray(vUnchecked<IByokLmOutputItem>()),
	responseId: vOptionalProp(vString()),
	usage: vOptionalProp(vObj({
		inputTokens: vOptionalProp(vNumber()),
		cachedTokens: vOptionalProp(vNumber()),
		outputTokens: vOptionalProp(vNumber()),
		reasoningTokens: vOptionalProp(vNumber()),
	})),
	error: vOptionalProp(vString()),
});

/** Host → client: nobody waits for the request anymore, so the client ends it at the model provider. */
export const ClientByokLmCancelNotification = 'vscode/byokLm/cancel';
export const clientByokLmCancelParamsValidator = vObj({ requestId: vString() });

/** Client → host: the client's models, after each connect and on every change. Names and limits only. */
export const ClientByokLmModelsNotification = 'vscode/byokLm/models';
export const clientByokLmModelsParamsValidator = vObj({
	models: vArray(vObj({
		vendor: vString(),
		id: vString(),
		name: vOptionalProp(vString()),
		modelIdentifier: vOptionalProp(vString()),
		maxContextWindowTokens: vOptionalProp(vNumber()),
		maxPromptTokens: vOptionalProp(vNumber()),
		maxOutputTokens: vOptionalProp(vNumber()),
		supportsVision: vOptionalProp(vBoolean()),
		supportedReasoningEfforts: vOptionalProp(vArray(vString())),
		defaultReasoningEffort: vOptionalProp(vString()),
	})),
});

/** Client → host: a piece of the answer to the request `requestId`. */
export const ClientByokLmDeltaNotification = 'vscode/byokLm/delta';
export const clientByokLmDeltaParamsValidator = vUnion(
	vObj({ requestId: vString(), kind: vLiteral('text'), delta: vString() }),
	vObj({ requestId: vString(), kind: vLiteral('reasoning'), id: vOptionalProp(vString()), delta: vString(), newSummaryPart: vBoolean(), encryptedContent: vOptionalProp(vString()) }),
	vObj({ requestId: vString(), kind: vLiteral('toolCall'), callId: vString(), name: vString(), isCustom: vBoolean(), value: vString() }),
);
export type ClientByokLmDeltaParams = ValidatorType<typeof clientByokLmDeltaParamsValidator>;

/** Copies only what a host may know about a model, so a new field of the local type is never sent by accident. */
export function toClientByokLmModel(model: IByokLmModelInfo): IByokLmModelInfo {
	const limit = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? value : undefined;
	return {
		vendor: model.vendor,
		id: model.id,
		name: model.name,
		modelIdentifier: model.modelIdentifier,
		maxContextWindowTokens: limit(model.maxContextWindowTokens),
		maxPromptTokens: limit(model.maxPromptTokens),
		maxOutputTokens: limit(model.maxOutputTokens),
		supportsVision: model.supportsVision,
		supportedReasoningEfforts: model.supportedReasoningEfforts,
		defaultReasoningEffort: model.defaultReasoningEffort,
	};
}

/** The models a client offers to one agent host. */
export interface IAgentHostClientByokLmProvider {
	readonly onDidChangeModels: Event<void>;
	/** Deltas of all requests of the window, also those of other hosts. */
	readonly onDidDelta: Event<IByokLmStreamDelta>;
	/** Whether to advertise the capability when connecting. */
	isEnabled(): boolean;
	listModels(token: CancellationToken): Promise<readonly IByokLmModelInfo[]>;
	/** Asks the user first when this host has not used the models before. */
	chat(request: IByokLmChatRequest, token: CancellationToken): Promise<IByokLmChatResult>;
}

export const IAgentHostClientByokLmService = createDecorator<IAgentHostClientByokLmService>('agentHostClientByokLmService');

/** Offers the window's own models to agent hosts on other machines. Implemented in the workbench. */
export interface IAgentHostClientByokLmService {
	readonly _serviceBrand: undefined;

	/** `address` identifies the host, also for the user's permission. */
	createProvider(address: string): IAgentHostClientByokLmProvider;
}

/** The provider for the host at `address`, or `undefined` in a window that has no models, such as the web Agents window. */
export function createClientByokLmProvider(instantiationService: IInstantiationService, address: string): IAgentHostClientByokLmProvider | undefined {
	let service: IAgentHostClientByokLmService | undefined;
	try {
		service = instantiationService.invokeFunction(accessor => accessor.get(IAgentHostClientByokLmService));
	} catch {
		return undefined; // not registered in this window
	}
	return service?.createProvider(address);
}
