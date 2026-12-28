/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { ByokLmImageMimeType, IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmContentPart, IByokLmInputItem } from '../../common/agentHostByokLm.js';
import type { ITeenvaImage, ITeenvaMessage, ITeenvaModel, ITeenvaModelRequest, ITeenvaModelResponse, ITeenvaRuntime, ITeenvaToolCall } from './teenvaRuntime.js';

const CANCELLED = 'The request was cancelled';

export interface ITeenvaModelEvents {
	/** Reasoning of the main agent as it arrives. Helpers and summaries stay silent. */
	onReasoning?(delta: string): void;
	onUsage?(usage: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }): void;
}

/** Calls the model through the editor window, which owns the address and the key. */
export class TeenvaBridgeModel implements ITeenvaModel {

	constructor(
		private readonly _runtime: Pick<ITeenvaRuntime, 'ModelError'>,
		private readonly _connection: () => IByokLmBridgeConnection | undefined,
		/** `vendor/model`, as the agent host lists it. */
		private readonly _agentModelId: string,
		private readonly _events: ITeenvaModelEvents = {},
	) { }

	async complete(request: ITeenvaModelRequest): Promise<ITeenvaModelResponse> {
		if (request.signal?.aborted) {
			throw new this._runtime.ModelError(CANCELLED, 'fatal');
		}
		const connection = this._connection();
		if (!connection) {
			// The window may be reloading or connecting again.
			throw new this._runtime.ModelError('No editor window offers the model. Open Teenva Coder and check the model settings.', 'retryable');
		}
		const requestId = generateUuid();
		const summary = request.purpose === 'summarize';
		const main = request.profile === 'parent' && !summary;
		const listener = connection.onDidDelta(delta => {
			if (delta.requestId !== requestId || request.signal?.aborted) {
				return;
			}
			if (delta.kind === 'text') {
				request.onTextDelta?.(delta.delta);
			} else if (delta.kind === 'reasoning' && main) {
				this._events.onReasoning?.(delta.delta);
			}
		});
		let result: IByokLmChatResult;
		try {
			result = await this._chat(connection, toBridgeRequest(request, requestId, this._agentModelId, summary), request.signal);
		} finally {
			listener.dispose();
		}
		if (result.error) {
			throw new this._runtime.ModelError(result.error, errorKind(result.error));
		}
		if (main && result.usage) {
			this._events.onUsage?.({
				inputTokens: result.usage.inputTokens,
				outputTokens: result.usage.outputTokens,
				cacheReadTokens: result.usage.cachedTokens,
			});
		}
		return fromBridgeResult(result);
	}

	/** Stop ends the request in the window and does not wait for its answer. */
	private async _chat(connection: IByokLmBridgeConnection, request: IByokLmChatRequest, signal: AbortSignal | undefined): Promise<IByokLmChatResult> {
		const cancellation = new CancellationTokenSource();
		let stop: (() => void) | undefined;
		try {
			const stopped = new Promise<never>((_resolve, reject) => {
				stop = () => {
					cancellation.cancel();
					reject(new this._runtime.ModelError(CANCELLED, 'fatal'));
				};
				signal?.addEventListener('abort', stop, { once: true });
			});
			return await Promise.race([connection.chat(request, cancellation.token), stopped]);
		} catch (error) {
			if (error instanceof this._runtime.ModelError) {
				throw error;
			}
			// The window was lost. The loop tries again when the text says so.
			const message = error instanceof Error ? error.message : String(error);
			throw new this._runtime.ModelError(message, errorKind(message));
		} finally {
			if (stop) {
				signal?.removeEventListener('abort', stop);
			}
			cancellation.dispose();
		}
	}
}

function toBridgeRequest(request: ITeenvaModelRequest, requestId: string, agentModelId: string, summary: boolean): IByokLmChatRequest {
	const slash = agentModelId.indexOf('/');
	return {
		requestId,
		vendor: agentModelId.slice(0, slash),
		modelId: agentModelId.slice(slash + 1),
		instructions: request.system,
		input: request.messages.flatMap(toInputItems),
		...(summary || request.tools.length === 0 ? {} : {
			tools: request.tools.map(tool => ({
				type: 'function' as const,
				name: tool.name,
				description: tool.description,
				parametersSchema: tool.inputSchema,
			})),
		}),
	};
}

export function toInputItems(message: ITeenvaMessage): IByokLmInputItem[] {
	const images = (message.images ?? []).map(toImagePart);
	if (message.role === 'tool' && message.toolCallId) {
		return [{
			type: 'function_call_output',
			callId: message.toolCallId,
			output: message.content,
			...(images.length > 0 ? { content: [{ type: 'text' as const, text: message.content }, ...images] } : {}),
		}];
	}
	if (message.role !== 'assistant') {
		// A tool result without a call id is a command the user typed. The model reads it as a note.
		return [{ type: 'message', role: 'user', content: [{ type: 'text', text: message.content }, ...images] }];
	}
	return [
		...(message.reasoning ? [{ type: 'reasoning' as const, summary: [message.reasoning] }] : []),
		...(message.content ? [{ type: 'message' as const, role: 'assistant' as const, content: [{ type: 'text' as const, text: message.content }] }] : []),
		...(message.toolCalls ?? []).map(call => ({
			type: 'function_call' as const,
			callId: call.id,
			name: call.name,
			argumentsJson: JSON.stringify(call.input ?? {}),
		})),
	];
}

function toImagePart(image: ITeenvaImage): IByokLmContentPart {
	return { type: 'image', mimeType: image.mediaType as ByokLmImageMimeType, data: image.base64 };
}

export function fromBridgeResult(result: IByokLmChatResult): ITeenvaModelResponse {
	let text = '';
	let reasoning = '';
	const toolCalls: ITeenvaToolCall[] = [];
	for (const item of result.output) {
		if (item.type === 'message') {
			text += item.content.map(part => part.text).join('');
		} else if (item.type === 'reasoning') {
			reasoning += item.summary.join('\n');
		} else if (item.type === 'function_call') {
			toolCalls.push({ id: item.callId, name: item.name, input: parseArguments(item.argumentsJson) });
		}
	}
	return {
		...(text ? { text } : {}),
		...(reasoning ? { reasoning } : {}),
		...(toolCalls.length > 0 ? { toolCalls } : {}),
		inputTokens: result.usage?.inputTokens,
		completionTokens: result.usage?.outputTokens,
		cachedTokens: result.usage?.cachedTokens,
	};
}

function parseArguments(json: string): unknown {
	try {
		return json.trim() ? JSON.parse(json) : {};
	} catch {
		// The runtime tells the model that the arguments were not valid.
		return json;
	}
}

function errorKind(message: string): 'retryable' | 'auth' | 'overflow' | 'fatal' {
	if (/\b(401|403)\b|unauthori[sz]ed|invalid api key|api key/i.test(message)) {
		return 'auth';
	}
	if (/context (length|window|size)|too many tokens|maximum context|prompt is too long/i.test(message)) {
		return 'overflow';
	}
	return /\b(429|5\d\d)\b|timed? ?out|overloaded|network|socket|ECONN|fetch failed|terminated|temporar/i.test(message) ? 'retryable' : 'fatal';
}
