/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Raw } from '@vscode/prompt-tsx';
import * as vscode from 'vscode';
import { parseCompactCommand, sessionLogRelative, sessionSummaryMessage, summaryTranscript } from '../../../../../../teenva-agent/src/compaction.ts';
import type { Message, ToolCall } from '../../../../../../teenva-agent/src/types.ts';
import { ChatFetchResponseType, ChatLocation } from '../../../platform/chat/common/commonTypes';
import { IEndpointProvider } from '../../../platform/endpoint/common/endpointProvider';
import { ILogService } from '../../../platform/log/common/logService';
import { IChatEndpoint } from '../../../platform/networking/common/networking';
import { CapturingToken } from '../../../platform/requestLogger/common/capturingToken';
import { IRequestLogger } from '../../../platform/requestLogger/common/requestLogger';
import { URI } from '../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { ConversationHistorySummarizationPrompt } from '../../prompts/node/agent/summarizedConversationHistory';
import { renderPromptElement } from '../../prompts/node/base/promptRenderer';
import {
	CODING_AGENT_SUMMARY_MAX_TOKENS,
	codingAgentSummaryPrompt,
	codingAgentSummarySystem,
	codingAgentMessagesToSummarize,
	codingAgentShouldCompact,
	codingAgentTailTokens,
	estimateTokens,
	workspaceSnapshotFromMessages,
} from '../../teenvaAgent/codingAgentCompaction';
import { rebuildWorkspaceNow } from '../../teenvaAgent/codingAgentContextPrompt';
import { useCopilotAgentLoop } from '../../teenvaAgent/copilotLoopSetting';
import { ChatVariablesCollection } from '../common/chatVariablesCollection';
import { TurnStatus } from '../common/conversation';
import { IBuildPromptContext } from '../common/intents';
import { addHistoryToConversation } from './chatParticipantRequestHandler';

import { sessionResourceToId } from '../../../platform/chat/common/chatDebugFileLoggerService';

const UTILITY_SUMMARY_MODELS = new Set(['copilot-utility', 'copilot-utility-small']);

export class ChatSummarizerProvider implements vscode.ChatSummarizer {

	constructor(
		@ILogService private readonly logService: ILogService,
		@IEndpointProvider private endpointProvider: IEndpointProvider,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IRequestLogger private readonly requestLogger: IRequestLogger,
	) { }

	async provideChatSummary(
		context: vscode.ChatContext,
		token: vscode.CancellationToken,
	): Promise<string> {
		if (!useCopilotAgentLoop()) {
			return this.provideUtilitySummary(context, token);
		}
		return this.provideCodingAgentSummary(context, token);
	}

	/** Flag off: the utility model and the existing conversation-summary prompt. */
	private async provideUtilitySummary(
		context: vscode.ChatContext,
		token: vscode.CancellationToken,
	): Promise<string> {

		const { turns } = this.instantiationService.invokeFunction(accessor => addHistoryToConversation(accessor, context.history));
		if (turns.filter(t => t.responseStatus === TurnStatus.Success).length === 0) {
			return '';
		}

		const endpoint = await this.endpointProvider.getChatEndpoint('copilot-utility-small');
		const promptContext: IBuildPromptContext = {
			requestId: 'chat-summary',
			query: '',
			history: turns,
			chatVariables: new ChatVariablesCollection(),
			isContinuation: false,
			toolCallRounds: undefined,
			toolCallResults: undefined,
		};

		let allMessages: Raw.ChatMessage[];
		try {
			const rendered = await renderPromptElement(
				this.instantiationService,
				endpoint,
				ConversationHistorySummarizationPrompt,
				{
					priority: 0,
					endpoint,
					location: ChatLocation.Panel,
					promptContext,
					maxToolResultLength: 2000,
					triggerSummarize: false,
					simpleMode: false,
					maxSummaryTokens: 7_000,
				},
				undefined,
				token
			);
			allMessages = rendered.messages;
		} catch (err) {
			this.logService.error(`Failed to render conversation summarization prompt: ${err instanceof Error ? err.message : String(err)}`);
			return '';
		}

		// Extract the parent session ID from the context's sessionResource (provided by VS Code)
		const sessionResource = context.sessionResource;
		const parentChatSessionId = sessionResource ? sessionResourceToId(URI.from(sessionResource)) : undefined;

		const capturingToken = new CapturingToken(
			'summarize',
			undefined,
			undefined,
			undefined,
			undefined,
			parentChatSessionId,
			'summarize',
		);

		const response = await this.requestLogger.captureInvocation(capturingToken, () => endpoint.makeChatRequest2({
			debugName: 'summarize',
			messages: allMessages,
			finishedCb: undefined,
			location: ChatLocation.Panel,
			userInitiatedRequest: false,
			interactionTypeOverride: 'conversation-background',
		}, token));

		if (token.isCancellationRequested) {
			return '';
		}

		if (response.type === ChatFetchResponseType.Success) {
			let summary = response.value.trim();
			if (summary.match(/^".*"$/)) {
				summary = summary.slice(1, -1);
			}
			return summary;
		} else {
			this.logService.error(`Failed to fetch conversation summary because of response type (${response.type}) and reason (${response.reason})`);
			return '';
		}
	}

	/** Flag on: summarize with the model already on the turn. Never substitute the utility model. */
	private async provideCodingAgentSummary(
		context: vscode.ChatContext,
		token: vscode.CancellationToken,
	): Promise<string> {
		const messages = historyToMessages(context.history);
		if (messages.length === 0) {
			return '';
		}

		const manual = compactCommandFromHistory(messages);
		const estimated = estimateTokens(messages, codingAgentSummarySystem(manual?.focus));
		if (codingAgentShouldCompact(estimated)) {
			this.logService.trace(`Coding-agent summary keeps a verbatim tail of ${codingAgentTailTokens(0)} tokens.`);
		}
		const transcript = codingAgentSummaryPrompt(summaryTranscript(codingAgentMessagesToSummarize(messages)));
		const endpoint = await this.resolveCodingAgentEndpoint(context);
		if (!endpoint) {
			return '';
		}

		const sessionResource = context.sessionResource;
		const parentChatSessionId = sessionResource ? sessionResourceToId(URI.from(sessionResource)) : undefined;
		const capturingToken = new CapturingToken(
			'summarize',
			undefined,
			undefined,
			undefined,
			undefined,
			parentChatSessionId,
			'summarize',
		);

		const response = await this.requestLogger.captureInvocation(capturingToken, () => endpoint.makeChatRequest2({
			debugName: 'summarize',
			messages: [
				textMessage(Raw.ChatRole.System, codingAgentSummarySystem(manual?.focus)),
				textMessage(Raw.ChatRole.User, transcript),
			],
			finishedCb: undefined,
			location: ChatLocation.Panel,
			userInitiatedRequest: false,
			interactionTypeOverride: 'conversation-compaction',
			requestOptions: {
				max_tokens: CODING_AGENT_SUMMARY_MAX_TOKENS,
				tools: [],
				tool_choice: 'none',
			},
			modelCapabilities: { enableThinking: false },
		}, token));

		if (token.isCancellationRequested) {
			return '';
		}

		if (response.type === ChatFetchResponseType.Success || (response.type === ChatFetchResponseType.Length && response.truncatedValue.trim())) {
			let summary = (response.type === ChatFetchResponseType.Success ? response.value : response.truncatedValue).trim();
			if (summary.match(/^".*"$/)) {
				summary = summary.slice(1, -1);
			}
			const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
			const historyPath = parentChatSessionId && workspaceRoot ? sessionLogRelative(workspaceRoot, parentChatSessionId) : 'the session history file';
			summary = sessionSummaryMessage(summary, historyPath).content;
			return this.appendWorkspaceNow(summary, messages);
		}
		this.logService.error(`Failed to fetch coding-agent summary because of response type (${response.type}) and reason (${response.reason})`);
		return '';
	}

	/** Reloads todos, git status, and files written so the stored summary is not the only picture of the workspace. */
	private async appendWorkspaceNow(summary: string, messages: Message[]): Promise<string> {
		if (!summary) {
			return summary;
		}
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (!root) {
			return summary;
		}
		try {
			const snapshot = workspaceSnapshotFromMessages(messages);
			const now = await rebuildWorkspaceNow({
				workspaceRoot: root,
				todos: snapshot.todos,
				filesWritten: snapshot.filesWritten,
				filesTouched: snapshot.filesTouched,
			});
			return now.trim() ? `${summary}\n\n${now}` : summary;
		} catch (err) {
			this.logService.warn(`Coding-agent summary kept the model text because workspace-now failed: ${err instanceof Error ? err.message : String(err)}`);
			return summary;
		}
	}

	private async resolveCodingAgentEndpoint(context: vscode.ChatContext): Promise<IChatEndpoint | undefined> {
		const fromHistory = modelIdFromHistory(context.history);
		const modelId = fromHistory ?? configuredChatModelId();
		if (!modelId) {
			this.logService.error('Coding-agent summary could not resolve a model from the conversation.');
			return undefined;
		}
		if (!fromHistory) {
			this.logService.trace(`Coding-agent summary is using the configured chat model "${modelId}" because history has no model id.`);
		}

		const languageModel = await this.selectLanguageModel(modelId);
		if (!languageModel) {
			this.logService.error(`Coding-agent summary could not resolve chat model "${modelId}".`);
			return undefined;
		}

		let endpoint: IChatEndpoint;
		try {
			endpoint = await this.endpointProvider.getChatEndpoint(languageModel);
		} catch (err) {
			this.logService.error(`Coding-agent summary failed to open the conversation model: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		}

		if (isUnrequestedUtility(endpoint.model, modelId, languageModel.id)) {
			this.logService.error(`Coding-agent summary refused utility model "${endpoint.model}" for conversation model "${modelId}".`);
			return undefined;
		}
		this.logService.trace(`Coding-agent summary uses ${languageModel.vendor}/${languageModel.id}.`);
		return endpoint;
	}

	private async selectLanguageModel(modelId: string): Promise<vscode.LanguageModelChat | undefined> {
		const selectors: vscode.LanguageModelChatSelector[] = [{ id: modelId }];
		const separator = modelId.search(/[/:]/);
		if (separator > 0 && separator < modelId.length - 1) {
			selectors.push({
				vendor: modelId.slice(0, separator),
				id: modelId.slice(separator + 1),
			});
		}
		selectors.push({ family: modelId });

		for (const selector of selectors) {
			let models: readonly vscode.LanguageModelChat[];
			try {
				models = await vscode.lm.selectChatModels(selector);
			} catch (err) {
				this.logService.warn(`Coding-agent summary could not list models: ${err instanceof Error ? err.message : String(err)}`);
				continue;
			}
			const picked = pickLanguageModel(models, modelId);
			if (picked) {
				return picked;
			}
		}
		return undefined;
	}
}

function textMessage(role: Raw.ChatRole.System | Raw.ChatRole.User, text: string): Raw.ChatMessage {
	if (role === Raw.ChatRole.System) {
		return { role: Raw.ChatRole.System, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text }] };
	}
	return { role: Raw.ChatRole.User, content: [{ type: Raw.ChatCompletionContentPartKind.Text, text }] };
}

function compactCommandFromHistory(messages: readonly Message[]): { focus: string; fold: boolean } | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role !== 'user') {
			continue;
		}
		return parseCompactCommand(message.content);
	}
	return undefined;
}

function historyToMessages(history: ReadonlyArray<vscode.ChatRequestTurn | vscode.ChatResponseTurn>): Message[] {
	const messages: Message[] = [];
	for (const turn of history) {
		if (isRequestTurn(turn)) {
			messages.push({ role: 'user', content: turn.prompt ?? '' });
			continue;
		}
		const texts: string[] = [];
		const toolCalls: ToolCall[] = [];
		for (const part of turn.response) {
			if (part instanceof vscode.ChatResponseMarkdownPart) {
				texts.push(part.value.value);
				continue;
			}
			const tool = toolCallFromPart(part);
			if (tool) {
				toolCalls.push(tool);
			}
		}
		const content = texts.join('');
		if (!content && toolCalls.length === 0) {
			continue;
		}
		messages.push({
			role: 'assistant',
			content,
			toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
		});
	}
	return messages;
}

function isRequestTurn(turn: vscode.ChatRequestTurn | vscode.ChatResponseTurn): turn is vscode.ChatRequestTurn {
	return turn instanceof vscode.ChatRequestTurn || ('prompt' in turn && !('response' in turn));
}

function toolCallFromPart(part: object): ToolCall | undefined {
	const record = part as { toolName?: unknown; toolCallId?: unknown; pastTenseMessage?: unknown; invocationMessage?: unknown };
	if (typeof record.toolName !== 'string' || !record.toolName) {
		return undefined;
	}
	const detail = markdownText(record.pastTenseMessage) || markdownText(record.invocationMessage);
	return {
		id: typeof record.toolCallId === 'string' && record.toolCallId ? record.toolCallId : record.toolName,
		name: record.toolName,
		input: detail ? { detail } : {},
	};
}

function markdownText(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}
	if (value && typeof value === 'object' && 'value' in value && typeof (value as { value?: unknown }).value === 'string') {
		return (value as { value: string }).value;
	}
	return '';
}

function modelIdFromHistory(history: ReadonlyArray<vscode.ChatRequestTurn | vscode.ChatResponseTurn>): string | undefined {
	for (let index = history.length - 1; index >= 0; index--) {
		const id = modelIdFromTurn(history[index]);
		if (id) {
			return id;
		}
	}
	return undefined;
}

function modelIdFromTurn(turn: vscode.ChatRequestTurn | vscode.ChatResponseTurn): string | undefined {
	if (isRequestTurn(turn)) {
		const modelId = (turn as { modelId?: unknown }).modelId;
		const id = stringId(modelId);
		if (id) {
			return id;
		}
	}
	const metadata = turn instanceof vscode.ChatResponseTurn ? turn.result?.metadata : undefined;
	if (metadata && typeof metadata === 'object') {
		const record = metadata as { resolvedModel?: unknown; modelId?: unknown; model?: unknown };
		const resolved = stringId(record.resolvedModel) ?? stringId(record.modelId) ?? stringId(record.model);
		if (resolved) {
			return resolved;
		}
	}
	if (!isRequestTurn(turn)) {
		for (const part of turn.response) {
			const resolved = stringId((part as { resolvedModel?: unknown }).resolvedModel);
			if (resolved) {
				return resolved;
			}
		}
	}
	return undefined;
}

function stringId(value: unknown): string | undefined {
	if (typeof value === 'string') {
		const trimmed = value.trim();
		return trimmed || undefined;
	}
	if (value && typeof value === 'object' && 'id' in value && typeof (value as { id?: unknown }).id === 'string') {
		const trimmed = (value as { id: string }).id.trim();
		return trimmed || undefined;
	}
	return undefined;
}

function configuredChatModelId(): string | undefined {
	const value = vscode.workspace.getConfiguration('chat').get<unknown>('defaultModel');
	if (typeof value !== 'string') {
		return undefined;
	}
	const trimmed = value.trim();
	if (!trimmed || trimmed.toLowerCase() === 'auto') {
		return undefined;
	}
	return trimmed;
}

function pickLanguageModel(models: readonly vscode.LanguageModelChat[], modelId: string): vscode.LanguageModelChat | undefined {
	if (models.length === 0) {
		return undefined;
	}
	const exact = models.filter(model =>
		model.id === modelId
		|| `${model.vendor}/${model.id}` === modelId
		|| `${model.vendor}:${model.id}` === modelId
	);
	if (exact.length === 1) {
		return exact[0];
	}
	return models.length === 1 ? models[0] : undefined;
}

function isUnrequestedUtility(endpointModel: string, requestedId: string, languageModelId: string): boolean {
	if (!UTILITY_SUMMARY_MODELS.has(endpointModel)) {
		return false;
	}
	return requestedId !== endpointModel
		&& languageModelId !== endpointModel
		&& !requestedId.endsWith(`/${endpointModel}`)
		&& !requestedId.endsWith(`:${endpointModel}`);
}
