import { ModelError, type AgentModel, type ModelProfile, type ModelRequest, type ModelResponse, type ToolCall } from './types.ts';

export interface ChatCompletionsModelOptions {
	url: string;
	modelId: string;
	apiKey?: string;
	vision: boolean;
	maxInputTokens: number;
	maxOutputTokens: number;
	fetchImpl?: typeof fetch;
}

export function teenvaProfile(partial?: Partial<ModelProfile>): ModelProfile {
	return {
		id: partial?.id ?? 'teenva-ai',
		vision: partial?.vision ?? false,
		maxInputTokens: partial?.maxInputTokens ?? 131_072,
		maxOutputTokens: partial?.maxOutputTokens ?? 16_000,
	};
}

/** OpenAI-compatible `/chat/completions` client. This is the model the editor will hand to `runAgent`. */
export function createChatCompletionsModel(options: ChatCompletionsModelOptions): AgentModel & { profile: ModelProfile } {
	const fetchImpl = options.fetchImpl ?? fetch;
	const profile = teenvaProfile({
		id: options.modelId,
		vision: options.vision,
		maxInputTokens: options.maxInputTokens,
		maxOutputTokens: options.maxOutputTokens,
	});

	return {
		profile,
		async complete(request: ModelRequest): Promise<ModelResponse> {
			const summarizing = request.purpose === 'summarize';
			const replyCap = options.maxOutputTokens > 0 ? options.maxOutputTokens : 16_000;
			const response = await fetchImpl(options.url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
				},
				body: JSON.stringify({
					model: options.modelId,
					messages: toApiMessages(request),
					// The server maps this to Ollama num_predict. Without it, finish_reason is never "length".
					max_tokens: summarizing ? (request.maxOutputTokens ?? 2048) : replyCap,
					...(summarizing ? {} : {
						tools: request.tools.map(tool => ({
							type: 'function',
							function: {
								name: tool.name,
								description: tool.description,
								parameters: tool.inputSchema,
							},
						})),
					}),
					metadata: {
						client: 'teenva-coder',
						...(summarizing ? { task: 'context_compaction' } : {}),
					},
				}),
			});
			const body = await response.text();
			if (!response.ok) {
				throw errorForStatus(response.status, body);
			}
			return parseCompletion(body);
		},
	};
}

function toApiMessages(request: ModelRequest): unknown[] {
	const messages: unknown[] = [{ role: 'system', content: request.system }];
	for (const message of request.messages) {
		if (message.role === 'tool') {
			messages.push({
				role: 'tool',
				tool_call_id: message.toolCallId,
				content: message.images && message.images.length > 0
					? [
						{ type: 'text', text: message.content },
						...message.images.map(image => ({
							type: 'image_url',
							image_url: { url: `data:${image.mediaType};base64,${image.base64}` },
						})),
					]
					: message.content,
			});
			continue;
		}
		if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
			messages.push({
				role: 'assistant',
				content: message.content,
				tool_calls: message.toolCalls.map(call => ({
					id: call.id,
					type: 'function',
					function: {
						name: call.name,
						arguments: JSON.stringify(call.input ?? {}),
					},
				})),
			});
			continue;
		}
		messages.push({ role: message.role, content: message.content });
	}
	return messages;
}

function parseCompletion(body: string): ModelResponse {
	let parsed: {
		choices?: Array<{
			finish_reason?: string;
			message?: {
				content?: string | null;
				tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
			};
		}>;
		usage?: { prompt_tokens?: number };
	};
	try {
		parsed = JSON.parse(body);
	} catch {
		throw new ModelError('Chat completion response was not JSON', 'fatal');
	}
	const choice = parsed.choices?.[0];
	const message = choice?.message;
	const toolCalls: ToolCall[] = [];
	for (const call of message?.tool_calls ?? []) {
		let input: unknown = {};
		if (call.function?.arguments) {
			try {
				input = JSON.parse(call.function.arguments);
			} catch {
				input = { _raw: call.function.arguments };
			}
		}
		toolCalls.push({
			id: call.id ?? `call_${toolCalls.length}`,
			name: call.function?.name ?? '',
			input,
		});
	}
	return {
		text: message?.content ?? '',
		toolCalls,
		hitOutputLimit: choice?.finish_reason === 'length',
		inputTokens: parsed.usage?.prompt_tokens,
	};
}

/** Ollama 0.40 forwards llama-server's 400, or its own 413, with one of these phrases. */
const CONTEXT_OVERFLOW = /context length|context size|maximum context|too many tokens|context window|exceeds the available context/i;

function errorForStatus(status: number, body: string): ModelError {
	if (status === 401 || status === 403) {
		return new ModelError(`The model endpoint rejected the API key (${status})`, 'auth', status);
	}
	if ((status === 400 || status === 413) && CONTEXT_OVERFLOW.test(body)) {
		return new ModelError('The request exceeded the model context window', 'overflow', status);
	}
	if (status === 408 || status === 429 || status >= 500) {
		return new ModelError(`The model endpoint returned ${status}`, 'retryable', status);
	}
	return new ModelError(`The model endpoint returned ${status}`, 'fatal', status);
}
