export interface ModelProbe {
	answered: boolean;
	/** `unknown` when the vision request was not sent or did not return a clear status. */
	vision: boolean | 'unknown';
	detail: string;
}

export interface ProbeOptions {
	url: string;
	modelId: string;
	apiKey?: string;
	fetchImpl?: typeof fetch;
}

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * Asks the endpoint for a one-word reply, then a 1x1 image.
 * Does not choose a context-window size. The caller must not write teenvaAi.ts from a failed or partial probe.
 */
export async function probeModel(options: ProbeOptions): Promise<ModelProbe> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (options.apiKey) {
		headers.authorization = `Bearer ${options.apiKey}`;
	}
	try {
		const text = await post(fetchImpl, options.url, headers, {
			model: options.modelId,
			messages: [{ role: 'user', content: 'Reply with the single word pong.' }],
			max_tokens: 16,
		});
		const answered = text.ok && /pong/i.test(text.content);
		if (!answered) {
			return {
				answered: false,
				vision: 'unknown',
				detail: `Endpoint did not answer (${text.status}). teenvaAi.ts is unchanged.`,
			};
		}
		const image = await post(fetchImpl, options.url, headers, {
			model: options.modelId,
			messages: [{
				role: 'user',
				content: [
					{ type: 'text', text: 'Reply with the single word pong.' },
					{ type: 'image_url', image_url: { url: `data:image/png;base64,${PIXEL}` } },
				],
			}],
			max_tokens: 16,
		});
		let vision: boolean | 'unknown' = 'unknown';
		if (image.status >= 200 && image.status < 300) {
			vision = true;
		} else if (image.status >= 400 && image.status < 500) {
			vision = false;
		}
		return {
			answered: true,
			vision,
			detail: `Endpoint answered. Vision is ${vision}. The context window was not measured, so teenvaAi.ts is unchanged.`,
		};
	} catch {
		return {
			answered: false,
			vision: 'unknown',
			detail: 'Probe could not reach the endpoint. teenvaAi.ts is unchanged.',
		};
	}
}

interface ProbeResponse {
	ok: boolean;
	status: number;
	content: string;
}

async function post(
	fetchImpl: typeof fetch,
	url: string,
	headers: Record<string, string>,
	body: unknown,
): Promise<ProbeResponse> {
	const response = await fetchImpl(url, {
		method: 'POST',
		headers,
		body: JSON.stringify(body),
	});
	const raw = await response.text();
	return { ok: response.ok, status: response.status, content: messageContent(raw) };
}

function messageContent(raw: string): string {
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== 'object') {
			return '';
		}
		const record = Object.fromEntries(Object.entries(value));
		const choices = record.choices;
		if (!Array.isArray(choices) || choices.length === 0) {
			return '';
		}
		const choice = choices[0];
		if (!choice || typeof choice !== 'object') {
			return '';
		}
		const message = Object.fromEntries(Object.entries(choice)).message;
		if (!message || typeof message !== 'object') {
			return '';
		}
		const content = Object.fromEntries(Object.entries(message)).content;
		return typeof content === 'string' ? content : '';
	} catch {
		return '';
	}
}
