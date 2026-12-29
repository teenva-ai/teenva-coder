import { codingAgentMetadata } from './chat-selection.ts';
import { parseLessons, rememberIncomingLessons } from './lesson-guard.ts';
import { detectPlatform, platformMetadata, type PlatformInfo } from './platform-info.ts';
import { ModelError, type AgentModel, type ModelProfile, type ModelRequest, type ModelResponse, type ToolCall } from './types.ts';

export interface ChatCompletionsModelOptions {
	url: string;
	modelId: string;
	apiKey?: string;
	vision: boolean;
	maxInputTokens: number;
	maxOutputTokens: number;
	/** Sent as `temperature` when set. The editor sends 0, so the live harness does the same by default. */
	temperature?: number;
	/** A server-side prompt addendum version (`v1`, `v2`, `off`). Used to compare prompt versions in the live harness. */
	promptAddendum?: string;
	/** Sent as platform metadata. Defaults to the platform the runtime put on the request, then the local one. */
	platform?: PlatformInfo;
	/** Workspace repo id so a later API call can load the same project facts. */
	repoId?: string;
	fetchImpl?: typeof fetch;
}

export function teenvaProfile(partial?: Partial<ModelProfile>): ModelProfile {
	return {
		id: partial?.id ?? 'teenva-ai',
		vision: partial?.vision ?? false,
		maxInputTokens: partial?.maxInputTokens ?? 49_000,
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
			let response: Response;
			try {
				response = await fetchImpl(options.url, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
					},
					body: JSON.stringify({
						model: options.modelId,
						messages: toApiMessages(request),
						stream: true,
						...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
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
							...codingAgentMetadata(
								summarizing,
								options.promptAddendum || options.repoId
									? {
										...(options.promptAddendum ? { modeName: 'agent', promptAddendum: options.promptAddendum } : {}),
										...(options.repoId ? { repoId: options.repoId } : {}),
									}
									: undefined,
							),
							...(request.reasoning && !summarizing ? { reasoning: request.reasoning } : {}),
							...platformMetadata(options.platform ?? request.platform ?? detectPlatform()),
						},
					}),
					signal: request.signal,
				});
			} catch (error) {
				if (request.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
					throw new ModelError('The request was cancelled', 'fatal');
				}
				throw error;
			}
			if (!response.ok) {
				throw errorForStatus(response.status, await response.text(), response.headers.get('retry-after') ?? undefined);
			}
			const contentType = response.headers.get('content-type') ?? '';
			if (contentType.includes('text/event-stream')) {
				return consumeSse(response, request.signal, request.onTextDelta);
			}
			return parseCompletion(await response.text());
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
				...(message.reasoning ? { reasoning_content: message.reasoning } : {}),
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
		messages.push({
			role: message.role,
			content: message.content,
			...(message.role === 'assistant' && message.reasoning ? { reasoning_content: message.reasoning } : {}),
		});
	}
	return messages;
}

function parseCompletion(body: string): ModelResponse {
	let parsed: {
		choices?: Array<{
			finish_reason?: string;
			message?: {
				content?: string | null;
				reasoning_content?: string | null;
				tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
			};
		}>;
		usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
		teenva_lessons?: unknown;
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
		...(message?.reasoning_content ? { reasoning: message.reasoning_content } : {}),
		toolCalls,
		hitOutputLimit: choice?.finish_reason === 'length',
		...usageFields(parsed.usage),
		...(rememberParsedLessons(parsed.teenva_lessons)),
	};
}

interface StreamChunk {
	choices?: Array<{
		finish_reason?: string | null;
		delta?: {
			content?: string | null;
			reasoning_content?: string | null;
			tool_calls?: Array<{
				index?: number;
				id?: string;
				function?: { name?: string; arguments?: string };
			}>;
		};
	}>;
	usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
	teenva_lessons?: unknown;
}

interface PartialToolCall {
	id?: string;
	name: string;
	arguments: string;
}

/** A stream that ends before a finish chunk is not a reply. Its tool calls are not run. */
async function consumeSse(response: Response, signal: AbortSignal | undefined, onTextDelta: ((delta: string) => void) | undefined): Promise<ModelResponse> {
	if (!response.body) {
		return parseSseEvents(await response.text(), onTextDelta);
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	const events: string[] = [];
	try {
		for (;;) {
			if (signal?.aborted) {
				await reader.cancel();
				throw new ModelError('The request was cancelled', 'fatal');
			}
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			buffer += decoder.decode(value, { stream: true });
			buffer = takeSseEvents(buffer, events);
		}
		buffer += decoder.decode();
		if (buffer.trim()) {
			takeSseEvents(`${buffer}\n\n`, events);
		}
	} finally {
		reader.releaseLock();
	}
	return parseSseEvents(events.join('\n\n'), onTextDelta);
}

function takeSseEvents(buffer: string, events: string[]): string {
	let rest = buffer;
	for (;;) {
		const split = rest.indexOf('\n\n');
		if (split < 0) {
			return rest;
		}
		events.push(rest.slice(0, split));
		rest = rest.slice(split + 2);
	}
}

export function parseSseEvents(body: string, onTextDelta?: (delta: string) => void): ModelResponse {
	const calls = new Map<number, PartialToolCall>();
	let text = '';
	let reasoning = '';
	let finishReason: string | undefined;
	const usageAcc: ReturnType<typeof usageFields> = {};
	let sawDone = false;
	let lessons: ReturnType<typeof parseLessons> = [];
	for (const event of body.split('\n\n')) {
		for (const line of event.split('\n')) {
			if (!line.startsWith('data:')) {
				continue;
			}
			const payload = line.slice(5).trim();
			if (!payload) {
				continue;
			}
			if (payload === '[DONE]') {
				sawDone = true;
				continue;
			}
			let chunk: StreamChunk;
			try {
				chunk = JSON.parse(payload) as StreamChunk;
			} catch {
				throw new ModelError('Chat completion stream was not JSON', 'fatal');
			}
			if (chunk.teenva_lessons) {
				lessons = parseLessons(chunk.teenva_lessons);
				rememberIncomingLessons(lessons);
			}
			const choice = chunk.choices?.[0];
			const delta = choice?.delta;
			if (delta?.content) {
				text += delta.content;
				onTextDelta?.(delta.content);
			}
			reasoning += delta?.reasoning_content ?? '';
			for (const [position, call] of (delta?.tool_calls ?? []).entries()) {
				const index = typeof call.index === 'number' ? call.index : position;
				const current = calls.get(index) ?? { name: '', arguments: '' };
				if (call.id) {
					current.id = call.id;
				}
				if (call.function?.name) {
					current.name += call.function.name;
				}
				if (call.function?.arguments) {
					current.arguments += call.function.arguments;
				}
				calls.set(index, current);
			}
			const hasPayload = Boolean(delta?.content) || (delta?.tool_calls?.length ?? 0) > 0;
			if (choice?.finish_reason && (chunk.usage || choice.finish_reason !== 'stop' || hasPayload)) {
				finishReason = choice.finish_reason;
			}
			if (chunk.usage) {
				Object.assign(usageAcc, usageFields(chunk.usage));
			}
		}
	}
	if (!sawDone && !finishReason) {
		throw new ModelError('The model stream ended before the reply finished', 'retryable');
	}
	if (isOnlyToolMarkup(text) && calls.size > 0) {
		text = '';
	}
	return {
		text,
		...(reasoning ? { reasoning } : {}),
		toolCalls: finishToolCalls([...calls.values()], finishReason),
		hitOutputLimit: finishReason === 'length',
		...usageAcc,
		...(lessons.length ? { lessons } : {}),
	};
}

function rememberParsedLessons(raw: unknown): { lessons?: ReturnType<typeof parseLessons> } {
	const lessons = parseLessons(raw);
	if (lessons.length) {
		rememberIncomingLessons(lessons);
		return { lessons };
	}
	return {};
}

function usageFields(usage: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined): {
	inputTokens?: number;
	completionTokens?: number;
	cachedTokens?: number;
} {
	if (!usage) {
		return {};
	}
	const fields: { inputTokens?: number; completionTokens?: number; cachedTokens?: number } = {};
	if (typeof usage.prompt_tokens === 'number') {
		fields.inputTokens = usage.prompt_tokens;
	}
	if (typeof usage.completion_tokens === 'number') {
		fields.completionTokens = usage.completion_tokens;
	}
	if (typeof usage.prompt_tokens_details?.cached_tokens === 'number') {
		fields.cachedTokens = usage.prompt_tokens_details.cached_tokens;
	}
	return fields;
}

function finishToolCalls(calls: PartialToolCall[], finishReason: string | undefined): ToolCall[] {
	const finished: ToolCall[] = [];
	for (const [index, call] of calls.entries()) {
		const raw = call.arguments.trim();
		let input: unknown = {};
		if (raw) {
			try {
				input = JSON.parse(raw);
			} catch {
				if (finishReason === 'length') {
					continue;
				}
				throw new ModelError('The model stream ended inside a tool call', 'retryable');
			}
		}
		finished.push({
			id: call.id ?? `call_${index}`,
			name: call.name,
			input,
		});
	}
	return finished;
}

function isOnlyToolMarkup(text: string): boolean {
	if (!text.trim()) {
		return false;
	}
	const rest = text.replace(/<tool_call>[\s\S]*?<\/tool_call>|<function=[\w.-]+>[\s\S]*?<\/function>/g, '');
	return rest.trim().length === 0;
}

/** The server could not read a tool call the model left open, for example `unfinished parameter "files"`. */
export const UNREADABLE_CALL = /\bparse \S+ call to\b|unfinished parameter/i;

/** The model's own reply was incomplete. Sending the same request again often breaks again, so the retry says what went wrong. */
export function isBrokenReply(error: ModelError): boolean {
	return /^The model stream ended|unfinished tool call/.test(error.message);
}

/** Ollama 0.40 forwards llama-server's 400, or its own 413, with one of these phrases. */
const CONTEXT_OVERFLOW = /context_length_exceeded|context length|context size|maximum context|too many tokens|context window|exceeds the available context/i;

function errorForStatus(status: number, body: string, retryAfter?: string): ModelError {
	if (status === 401 || status === 403) {
		return new ModelError(`The model endpoint rejected the API key (${status})`, 'auth', status, retryAfter);
	}
	if ((status === 400 || status === 413) && CONTEXT_OVERFLOW.test(body)) {
		return new ModelError('The request exceeded the model context window', 'overflow', status, retryAfter);
	}
	if (status >= 500 && UNREADABLE_CALL.test(body)) {
		return new ModelError(`The model sent an unfinished tool call (${status})`, 'retryable', status, retryAfter);
	}
	if (status === 408 || status === 429 || status >= 500) {
		return new ModelError(`The model endpoint returned ${status}`, 'retryable', status, retryAfter);
	}
	return new ModelError(`The model endpoint returned ${status}`, 'fatal', status, retryAfter);
}
