export interface TabEdit {
	at: number;
	path: string;
	text: string;
}

export interface TabPrompt {
	system: string;
	user: string;
}

const PREFIX_CAP = 2_000;
const SUFFIX_CAP = 800;
const EDIT_CAP = 1_500;
const COMPLETION_CAP = 400;

/** Ghost-text prompt. This is not an agent turn: no tools, no transcript. */
export function buildTabPrompt(input: { prefix: string; suffix: string; recentEdits: string }): TabPrompt {
	const prefix = tail(input.prefix, PREFIX_CAP);
	const suffix = input.suffix.slice(0, SUFFIX_CAP);
	const recentEdits = input.recentEdits.trim().slice(0, EDIT_CAP) || '(none)';
	return {
		system: 'You are Teenva Tab. Reply with only the text to insert at the cursor. No explanation and no markdown fence.',
		user: `Prefix:\n${prefix}\n\nSuffix:\n${suffix}\n\nRecent edits:\n${recentEdits}`,
	};
}

export function recentEditSummary(edits: readonly TabEdit[], now: number, windowMs = 60_000): string {
	return edits
		.filter(edit => now - edit.at <= windowMs && now - edit.at >= 0)
		.map(edit => `${edit.path}: ${edit.text}`)
		.join('\n')
		.slice(0, EDIT_CAP);
}

export function parseTabCompletion(text: string): string {
	let body = text.trim();
	const fenced = /^```[a-z]*\n?([\s\S]*?)```$/i.exec(body);
	if (fenced?.[1]) {
		body = fenced[1].trim();
	}
	if (!body || body.length > COMPLETION_CAP) {
		return '';
	}
	return body;
}

export interface TabCompletionOptions {
	url: string;
	modelId: string;
	apiKey?: string;
	prefix: string;
	suffix: string;
	recentEdits: string;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
}

/** One short completion request. Failures and aborts return an empty suggestion. */
export async function requestTabCompletion(options: TabCompletionOptions): Promise<string> {
	if (options.signal?.aborted) {
		return '';
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const prompt = buildTabPrompt(options);
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (options.apiKey) {
		headers.authorization = `Bearer ${options.apiKey}`;
	}
	try {
		const response = await fetchImpl(options.url, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				model: options.modelId,
				messages: [
					{ role: 'system', content: prompt.system },
					{ role: 'user', content: prompt.user },
				],
				max_tokens: 48,
				temperature: 0,
			}),
			signal: options.signal,
		});
		if (!response.ok) {
			return '';
		}
		return parseTabCompletion(messageContent(await response.text()));
	} catch {
		return '';
	}
}

function tail(text: string, max: number): string {
	return text.length <= max ? text : text.slice(text.length - max);
}

function messageContent(raw: string): string {
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== 'object') {
			return '';
		}
		const record = Object.fromEntries(Object.entries(value));
		const choices = record.choices;
		if (!Array.isArray(choices) || choices.length === 0 || !choices[0] || typeof choices[0] !== 'object') {
			return '';
		}
		const message = Object.fromEntries(Object.entries(choices[0])).message;
		if (!message || typeof message !== 'object') {
			return '';
		}
		const content = Object.fromEntries(Object.entries(message)).content;
		return typeof content === 'string' ? content : '';
	} catch {
		return '';
	}
}
