export interface RemoteClient {
	baseUrl: string;
	apiKey?: string;
	fetchImpl?: typeof fetch;
}

export interface RemoteResponse {
	status: number;
	text: string;
	bytes: Uint8Array;
	contentType: string;
	/** Response headers, lower-cased names. Present on responses made by `remoteRequest`/`remoteJson`. */
	headers?: Record<string, string>;
}

/** A GET or POST with extra request headers (for example `If-None-Match`) and an abort signal. */
export async function remoteRequest(
	remote: RemoteClient,
	method: 'GET' | 'POST',
	path: string,
	options: { body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<RemoteResponse> {
	const fetchImpl = remote.fetchImpl ?? fetch;
	const hasBody = method === 'POST';
	const response = await fetchImpl(`${remote.baseUrl.replace(/\/$/, '')}${path}`, {
		method,
		headers: {
			...(remote.apiKey ? { Authorization: `Bearer ${remote.apiKey}` } : {}),
			...(hasBody ? { 'Content-Type': 'application/json' } : {}),
			...options.headers,
		},
		...(hasBody ? { body: JSON.stringify(options.body ?? {}) } : {}),
		...(options.signal ? { signal: options.signal } : {}),
	});
	return toRemoteResponse(response);
}

async function toRemoteResponse(response: Response): Promise<RemoteResponse> {
	const bytes = new Uint8Array(await response.arrayBuffer());
	const headers: Record<string, string> = {};
	response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
	return { status: response.status, text: new TextDecoder().decode(bytes), bytes, contentType: response.headers.get('content-type') ?? '', headers };
}

export async function remoteJson(remote: RemoteClient, path: string, body: unknown): Promise<RemoteResponse> {
	return remoteSend(remote, path, {
		'Content-Type': 'application/json',
	}, JSON.stringify(body));
}

export async function remoteUpload(
	remote: RemoteClient,
	path: string,
	file: { name: string; type: string; bytes: Uint8Array },
): Promise<RemoteResponse> {
	const form = new FormData();
	form.set('file', new Blob([file.bytes], { type: file.type }), file.name);
	return remoteSend(remote, path, {}, form);
}

async function remoteSend(remote: RemoteClient, path: string, headers: Record<string, string>, body: string | FormData): Promise<RemoteResponse> {
	const fetchImpl = remote.fetchImpl ?? fetch;
	const response = await fetchImpl(`${remote.baseUrl.replace(/\/$/, '')}${path}`, {
		method: 'POST',
		headers: {
			...(remote.apiKey ? { Authorization: `Bearer ${remote.apiKey}` } : {}),
			...headers,
		},
		body,
	});
	const bytes = new Uint8Array(await response.arrayBuffer());
	const contentType = response.headers.get('content-type') ?? '';
	const text = new TextDecoder().decode(bytes);
	return { status: response.status, text, bytes, contentType };
}

export function remoteText(response: RemoteResponse): { ok: true; text: string } | { ok: false; error: string } {
	if (response.status < 200 || response.status >= 300) {
		return { ok: false, error: `The server returned ${response.status}: ${response.text.slice(0, 500)}` };
	}
	try {
		const parsed = JSON.parse(response.text) as { text?: unknown; detail?: unknown };
		if (typeof parsed.text === 'string') {
			return { ok: true, text: parsed.text };
		}
		if (parsed.detail !== undefined) {
			return { ok: false, error: String(parsed.detail) };
		}
	} catch {
		// A binary body is not JSON. The caller uses the bytes.
	}
	return { ok: true, text: response.text };
}
