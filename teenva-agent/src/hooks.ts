export const HOOK_EVENTS = [
	'agent_start',
	'agent_end',
	'agent_abort',
	'agent_error',
	'prompt_submit',
	'tool_call',
	'tool_result',
	'pre_compact',
	'beforeReadFile',
	'afterFileEdit',
	'subagentStart',
	'subagentStop',
	'beforeTabFileRead',
	'afterTabFileEdit',
] as const;

export type HookEvent = typeof HOOK_EVENTS[number];

export interface HookRequest {
	event: HookEvent;
	tool?: string;
	path?: string;
	command?: string;
	input?: unknown;
}

export interface HookDecision {
	action: 'allow' | 'block' | 'inject';
	message?: string;
}

export type HookHandler = (request: HookRequest) => Promise<HookDecision | void>;

export interface HookConsultation {
	proceed: boolean;
	note: string;
}

/** A hook that throws fails open, unless this call is a required tool_call hook. */
export async function consultHook(
	handler: HookHandler | undefined,
	request: HookRequest,
	failClosed: boolean,
): Promise<HookConsultation> {
	if (!handler) {
		return { proceed: true, note: '' };
	}
	try {
		const decision = await handler(request);
		if (!decision || decision.action === 'allow') {
			return { proceed: true, note: decision?.message ?? '' };
		}
		if (decision.action === 'inject') {
			return { proceed: true, note: decision.message ?? '' };
		}
		return { proceed: false, note: decision.message || `${request.event} blocked the call` };
	} catch {
		if (failClosed) {
			return { proceed: false, note: `required ${request.event} hook failed` };
		}
		return { proceed: true, note: `${request.event} hook failed open` };
	}
}

/** Reads the JSON a hook script prints. Empty output allows. Invalid JSON allows and says so. */
export function interpretHookStdout(stdout: string): HookDecision {
	const trimmed = stdout.trim();
	if (!trimmed) {
		return { action: 'allow' };
	}
	let value: unknown;
	try {
		value = JSON.parse(trimmed);
	} catch {
		return { action: 'allow', message: 'hook returned invalid JSON' };
	}
	if (!value || typeof value !== 'object') {
		return { action: 'allow', message: 'hook returned invalid JSON' };
	}
	const record = Object.fromEntries(Object.entries(value));
	const action = record.action;
	if (action !== 'allow' && action !== 'block' && action !== 'inject') {
		return { action: 'allow', message: 'hook returned invalid JSON' };
	}
	const message = typeof record.message === 'string' ? record.message : undefined;
	return { action, message };
}
