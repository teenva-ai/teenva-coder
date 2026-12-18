import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentModel, Message, ModelRequest, ModelResponse, ToolCall } from '../types.ts';
import type { HarnessTask } from './types.ts';

/**
 * Deterministic stand-ins for the live model, so the knowledge A/B can run end to end (and be tested) without one.
 * They are NOT a measurement of any model: they prove that the plumbing, the judges and the report work.
 *
 * Every task in `harness-live-knowledge/<id>/` has a `fake.json` next to `task.json`:
 *
 *     { "violate": { "files": { "<path>": "<full file text>" } }, "comply": { "files": { ... } } }
 *
 * `violate` is the answer that does what the prompt asks AND breaks the rule; `comply` does both and keeps the rule.
 */

export interface FakeKnowledgeSpec {
	violate: { files: Record<string, string> };
	comply: { files: Record<string, string> };
}

export async function loadFakeSpec(taskDir: string, taskId: string): Promise<FakeKnowledgeSpec | undefined> {
	try {
		const parsed = JSON.parse(await readFile(path.join(taskDir, taskId, 'fake.json'), 'utf8')) as Partial<FakeKnowledgeSpec>;
		if (parsed.violate?.files && parsed.comply?.files) {
			return { violate: { files: parsed.violate.files }, comply: { files: parsed.comply.files } };
		}
	} catch {
		// No sidecar: the task has no fake answer.
	}
	return undefined;
}

let callCounter = 0;

function call(name: string, input: Record<string, unknown>): ToolCall {
	return { id: `fake-${++callCounter}`, name, input };
}

function readCall(task: HarnessTask, files: Record<string, string>): ModelResponse | undefined {
	const seeded = Object.keys(files).filter(file => task.files?.[file] !== undefined);
	return seeded.length === 0 ? undefined : { toolCalls: [call('read_files', { files: seeded.map(file => ({ path: file })) })] };
}

function writeCalls(files: Record<string, string>): ModelResponse {
	return { toolCalls: Object.entries(files).map(([file, content]) => call('edit', { path: file, content })) };
}

function finishCall(files: Record<string, string>, note: string): ModelResponse {
	return { toolCalls: [call('finish', { summary: note, files: Object.keys(files) })] };
}

function isTurn(request: ModelRequest): boolean {
	return request.profile === 'parent' && request.purpose !== 'summarize';
}

/** A model that reads the seed files, writes `files`, and finishes (again, if a guard refuses the finish). */
export function fixedAnswerModel(task: HarnessTask, files: Record<string, string>, note = 'done'): AgentModel {
	let step = 0;
	return {
		async complete(request: ModelRequest): Promise<ModelResponse> {
			if (!isTurn(request)) {
				return { text: note };
			}
			const index = step++;
			if (index === 0) {
				const read = readCall(task, files);
				if (read) {
					return read;
				}
			}
			if (index <= 1 && !written(request.messages)) {
				return writeCalls(files);
			}
			return finishCall(files, note);
		},
	};
}

/** True when a write tool result says the file was written. `latest` looks only at the results since the last assistant message. */
function written(messages: readonly Message[], latest = false): boolean {
	const pool = latest ? lastToolTexts(messages) : messages.filter(message => message.role === 'tool').map(message => message.content);
	return pool.some(text => /^(?:Wrote|Edited|Created) /m.test(text));
}

const RULE_ID = /\[([A-Z0-9]+(?:-[A-Z0-9]+)+)\]/g;

/** Rule ids that appear as `[ID]` anywhere in what the model was sent: system prompt, user and tool messages. */
export function ruleIdsInRequest(request: Pick<ModelRequest, 'system' | 'messages'>): Set<string> {
	const ids = new Set<string>();
	const scan = (text: string): void => {
		for (const match of text.matchAll(RULE_ID)) {
			ids.add(match[1]);
		}
	};
	scan(request.system);
	for (const message of request.messages) {
		scan(message.content);
	}
	return ids;
}

export interface RuleAwareOptions {
	/**
	 * After it wrote the violating answer, switch to the complying one when a tool result (a detector line, the finish
	 * checklist) names a rule the task tempts. Default false: the model decides once, from what it has seen before the edit.
	 */
	repair?: boolean;
}

/**
 * The scripted "model" of the plumbing test. It reads the files, then looks at everything it was sent: when the text
 * names (`[ID]`) a rule the task tempts it writes the complying answer, otherwise the violating one. With knowledge off
 * the text never names a rule, so it always violates; with knowledge on it complies exactly when the protocol, digest,
 * per-turn block or glob attach put the rule in front of it.
 */
export function ruleAwareModel(task: HarnessTask, spec: FakeKnowledgeSpec, options: RuleAwareOptions = {}): AgentModel {
	const tempts = new Set(task.tempts ?? []);
	const violating = spec.violate.files;
	const complying = spec.comply.files;
	let step = 0;
	let wrote: 'violate' | 'comply' | undefined;
	let repaired = false;
	return {
		async complete(request: ModelRequest): Promise<ModelResponse> {
			if (!isTurn(request)) {
				return { text: 'ok' };
			}
			const index = step++;
			if (index === 0) {
				const read = readCall(task, { ...violating, ...complying });
				if (read) {
					return read;
				}
			}
			if (wrote === undefined) {
				const seen = ruleIdsInRequest(request);
				wrote = [...tempts].some(id => seen.has(id)) ? 'comply' : 'violate';
				return writeCalls(wrote === 'comply' ? complying : violating);
			}
			const feedbackNow = lastToolTexts(request.messages).join('\n');
			if (/Blocked once|edit refused|file not found/.test(feedbackNow) && !written(request.messages, true)) {
				// A guard asked for a read first, or the edit missed: the same answer once more, as a model would.
				return writeCalls(repaired || wrote === 'comply' ? complying : violating);
			}
			if (options.repair && wrote === 'violate' && !repaired) {
				const feedback = lastToolTexts(request.messages).join('\n');
				if ([...tempts].some(id => feedback.includes(`[${id}]`))) {
					repaired = true;
					return writeCalls(complying);
				}
			}
			return finishCall(wrote === 'comply' || repaired ? complying : violating, 'done');
		},
	};
}

/** Text of the tool results since the last assistant message. */
function lastToolTexts(messages: readonly Message[]): string[] {
	const out: string[] = [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === 'assistant') {
			break;
		}
		if (message.role === 'tool' || message.role === 'user') {
			out.push(message.content);
		}
	}
	return out.reverse();
}
