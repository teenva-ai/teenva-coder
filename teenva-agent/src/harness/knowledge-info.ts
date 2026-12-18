import type { AgentModel, ModelRequest, ModelResponse, RunResult } from '../types.ts';
import { approxTokens, KNOWLEDGE_PROTOCOL, KNOWLEDGE_PROTOCOL_NO_TOOL } from '../knowledge/protocol.ts';
import { TURN_HEADER } from '../knowledge/turn.ts';
import type { HarnessKnowledgeMode, KnowledgeRunInfo } from './types.ts';

/**
 * What the knowledge system did in one harness run, read from three places the runtime already exposes:
 * the counters in `RunResult.knowledge`, the ledger the runtime saves with the session (`.teenva/sessions/<id>.knowledge.json`
 * in the host), and the text the model actually received (the first system prompt and the tool results).
 * Nothing here changes a run.
 */

const DIGEST_HEADER = 'Rule digest for this stack:';
const ATTACH_BLOCK = /Rules for \S+ \(Teenva knowledge\):\n[\s\S]*?(?=\n\n|$)/g;
const DETECTOR_LINE = /^Knowledge check: (\S+):(\d+) \[([A-Z0-9]+(?:-[A-Z0-9]+)+)\]/gm;
const CHECKLIST_START = 'Knowledge check (advice only';
const CHECKLIST_RULE = /^- \[([A-Z0-9]+(?:-[A-Z0-9]+)+)\]/gm;

export function emptyKnowledgeInfo(mode: HarnessKnowledgeMode): KnowledgeRunInfo {
	return {
		mode, active: false, shownRuleIds: [], shownVia: {}, detectorRuleIds: [], detectorFindings: 0, checklistShown: false,
		checklistRuleIds: [], attaches: 0, turnBlocks: 0, protocolTokens: 0, digestTokens: 0, turnTokens: 0, toolTokens: 0, injectedTokens: 0,
	};
}

export interface RequestRecorder {
	model: AgentModel;
	/** Requests in order. */
	requests: ModelRequest[];
	/** Sum of the prompt tokens the provider reported (`ModelResponse.inputTokens`). Undefined when it reported none. */
	inputTokens(): number | undefined;
}

/** Wraps a model so the harness can see what it was sent. The wrapped model gets the same request and returns the same response. */
export function recordRequests(inner: AgentModel): RequestRecorder {
	const requests: ModelRequest[] = [];
	let tokens: number | undefined;
	return {
		requests,
		inputTokens: () => tokens,
		model: {
			async complete(request: ModelRequest): Promise<ModelResponse> {
				requests.push(request);
				const response = await inner.complete(request);
				if (typeof response.inputTokens === 'number' && Number.isFinite(response.inputTokens)) {
					tokens = (tokens ?? 0) + response.inputTokens;
				}
				return response;
			},
		},
	};
}

/** Protocol, digest and per-turn block of a system prompt, in `ceil(chars / 4)` tokens, as the knowledge budgets count them. */
export function systemKnowledgeTokens(system: string): { protocol: number; digest: number; turn: number } {
	const out = { protocol: 0, digest: 0, turn: 0 };
	const protocol = [KNOWLEDGE_PROTOCOL, KNOWLEDGE_PROTOCOL_NO_TOOL].find(text => system.includes(text));
	if (protocol) {
		out.protocol = approxTokens(protocol);
		const after = system.indexOf(DIGEST_HEADER, system.indexOf(protocol) + protocol.length);
		if (after >= 0 && system.slice(system.indexOf(protocol) + protocol.length, after).trim() === '') {
			const end = system.indexOf('\n\n', after);
			out.digest = approxTokens(system.slice(after, end < 0 ? undefined : end));
		}
	}
	const turn = system.indexOf(TURN_HEADER);
	if (turn >= 0) {
		const end = system.indexOf('\n\n', turn);
		out.turn = approxTokens(system.slice(turn, end < 0 ? undefined : end));
	}
	return out;
}

export interface CollectInput {
	mode: HarnessKnowledgeMode;
	result: Pick<RunResult, 'knowledge'>;
	/** Text of every tool result, in order. */
	toolOutputs: readonly string[];
	/** The parent requests the model received. */
	requests: readonly ModelRequest[];
	/** Host files by absolute path; the saved ledger is read from here. */
	files: ReadonlyMap<string, string>;
}

export function collectKnowledgeInfo(input: CollectInput): KnowledgeRunInfo {
	const info = emptyKnowledgeInfo(input.mode);
	const counters = input.result.knowledge;
	if (!counters) {
		return info;
	}
	info.active = true;
	info.attaches = counters.attaches;
	info.turnBlocks = counters.turnBlocks;
	info.checklistShown = counters.checklistShown > 0;

	const ledger = readLedger(input.files);
	for (const [id, entry] of Object.entries(ledger)) {
		info.shownRuleIds.push(id);
		info.shownVia[id] = entry;
	}

	const detectorIds: string[] = [];
	let toolTokens = 0;
	const checklistIds: string[] = [];
	let findings = 0;
	for (const output of input.toolOutputs) {
		for (const block of output.match(ATTACH_BLOCK) ?? []) {
			toolTokens += approxTokens(block);
		}
		// Detector lines (`Knowledge check: file:line [ID] ...`); the checklist header says `Knowledge check (advice only` and is counted below.
		for (const line of output.split('\n')) {
			if (line.startsWith('Knowledge check: ')) {
				toolTokens += approxTokens(line);
			}
		}
		for (const match of output.matchAll(DETECTOR_LINE)) {
			findings++;
			if (!detectorIds.includes(match[3])) {
				detectorIds.push(match[3]);
			}
		}
		const checklist = output.indexOf(CHECKLIST_START);
		if (checklist >= 0) {
			const text = output.slice(checklist);
			toolTokens += approxTokens(text);
			for (const match of text.matchAll(CHECKLIST_RULE)) {
				if (!checklistIds.includes(match[1])) {
					checklistIds.push(match[1]);
				}
			}
		}
	}
	info.detectorRuleIds = detectorIds;
	// The runtime counts fresh findings; "more findings" summary lines are not rule lines, so the larger of the two is the honest number.
	info.detectorFindings = Math.max(counters.detectorFindings, findings);
	info.checklistRuleIds = checklistIds;
	info.toolTokens = toolTokens;

	const first = input.requests.find(request => request.profile === 'parent' && request.purpose !== 'summarize');
	if (first) {
		const tokens = systemKnowledgeTokens(first.system);
		info.protocolTokens = tokens.protocol;
		info.digestTokens = tokens.digest;
		info.turnTokens = tokens.turn;
	}
	info.injectedTokens = info.protocolTokens + info.digestTokens + info.turnTokens + info.toolTokens;
	return info;
}

/** The ledger the runtime saved with the session: rule id to the channel that showed it. Empty when nothing was saved. */
function readLedger(files: ReadonlyMap<string, string>): Record<string, string> {
	for (const [file, text] of files) {
		if (!file.endsWith('.knowledge.json')) {
			continue;
		}
		try {
			const parsed = JSON.parse(text) as { ledger?: { shown?: Record<string, { via?: string }> } };
			const out: Record<string, string> = {};
			for (const [id, entry] of Object.entries(parsed.ledger?.shown ?? {})) {
				out[id] = typeof entry?.via === 'string' ? entry.via : 'unknown';
			}
			return out;
		} catch {
			return {};
		}
	}
	return {};
}
