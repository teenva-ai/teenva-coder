/**
 * Per-turn injection (K4b): classify the phase of the user's task, ask the knowledge service in push mode (confidence
 * gated), and inject what passed under "Rules that apply to this task". Nothing passes, nothing is injected, 0 tokens.
 *
 * The query starts as early as possible and runs in parallel with the rest of prompt assembly. Waiting for it is capped
 * at the service's own limit (plus a small margin), so a slow backend never delays the turn.
 */

import type { KnowledgePhase, KnowledgeResult, KnowledgeService, KnowledgeStack } from './api.ts';
import type { RulesLedger } from './ledger.ts';
import { approxTokens, MIN_TURN_FLOOR, type KnowledgeBudgets } from './protocol.ts';

export const TURN_HEADER = 'Rules that apply to this task (Teenva knowledge):';
/** The service answers within 400 ms (push); this only guards against a service that does not honour its cap. */
export const TURN_WAIT_MS = 900;
/** A rule line needs at least this much room to be worth injecting. */
export const MIN_ROOM_TOKENS = 40;
const MAX_QUERY_CHARS = 1200;
/** The pre-retrieval block and this block together stay inside this share of the window. */
export const TURN_WINDOW_SHARE = 0.15;
export { MIN_TURN_FLOOR };

const REVIEW = /\b(?:review(?:ing)?|audit|code review|security review|look over|sanity[- ]check|critique|pull request|pr feedback)\b/i;
const REFACTOR = /\b(?:refactor(?:ing)?|clean ?up|restructure|reorgani[sz]e|rename|extract|simplify|deduplicate|dedupe|tidy|decouple|split up|modulari[sz]e)\b/i;
const DEBUG = /\b(?:bug|bugs|debug(?:ging)?|error|errors|exception|traceback|stack ?trace|crash(?:es|ed|ing)?|fails?|failed|failing|failure|broken|not working|doesn'?t work|regression|flaky|hang|hangs|segfault|wrong output|why (?:does|is|do|are))\b/i;
const PLAN = /\b(?:plan|design|architect(?:ure)?|approach|propose|proposal|spec|roadmap|strategy|outline|how should (?:we|i)|trade-?offs?|options for)\b/i;
const CHIT_CHAT = /^(?:hi|hello|hey|yo|thanks?|thank you|thx|ok(?:ay)?|yes|yep|yeah|no|nope|sure|great|cool|nice|lgtm|continue|go on|go ahead|proceed|done|stop|retry|try again|do it|looks good|sounds good|perfect|awesome|got it)\b/i;

/** Plan mode is always `plan`. Otherwise the wording decides: review, refactor, debug, plan, and `implement` when nothing else fits. */
export function classifyPhase(task: string, modeName?: string): KnowledgePhase {
	if (modeName && /^plan$/i.test(modeName.trim())) {
		return 'plan';
	}
	const text = task.slice(0, MAX_QUERY_CHARS);
	if (REVIEW.test(text)) {
		return 'review';
	}
	if (REFACTOR.test(text)) {
		return 'refactor';
	}
	if (DEBUG.test(text)) {
		return 'debug';
	}
	if (PLAN.test(text)) {
		return 'plan';
	}
	return 'implement';
}

/** No query for an empty message, a slash command, an acknowledgement or a one-word reply. */
export function shouldQueryTurn(task: string | undefined): task is string {
	const text = (task ?? '').trim();
	if (text.length < 12 || text.startsWith('/') || text.startsWith('[Session summary')) {
		return false;
	}
	return !(text.length < 40 && CHIT_CHAT.test(text));
}

/**
 * Tokens left for the knowledge block when the pre-retrieval block took `preTokens` of the window share.
 * Pre-retrieval is clamped so at least `MIN_TURN_FLOOR` of the share stays for turn rules (when the share is large enough).
 */
export function turnRoom(budgets: KnowledgeBudgets, window: number, preTokens: number): number {
	const share = Math.floor((Number.isFinite(window) && window > 0 ? window : 128_000) * TURN_WINDOW_SHARE);
	const floor = Math.min(MIN_TURN_FLOOR, share);
	const preCap = Math.max(0, share - floor);
	const pre = Math.min(Math.max(0, preTokens), preCap);
	return Math.max(0, Math.min(budgets.turn, share - pre));
}

/** Max pre-retrieval tokens that still leave `MIN_TURN_FLOOR` inside the shared window. */
export function preRetrievalCap(window: number): number {
	const share = Math.floor((Number.isFinite(window) && window > 0 ? window : 128_000) * TURN_WINDOW_SHARE);
	return Math.max(0, share - Math.min(MIN_TURN_FLOOR, share));
}

export interface TurnBlock {
	text: string;
	ruleIds: string[];
	tokens: number;
}

const EMPTY_BLOCK: TurnBlock = { text: '', ruleIds: [], tokens: 0 };
const RULE_LINE = /^\s*\[([A-Z0-9]+(?:-[A-Z0-9]+)+)\]/;

/** Whole rule lines, best first, until `room` tokens or `maxRules` rules are used. Nothing when not even one fits. */
export function renderTurnBlock(result: KnowledgeResult | undefined, room: number, maxRules: number, alreadyShown?: ReadonlySet<string>): TurnBlock {
	if (!result || !result.gate.passed || !result.text.trim() || room < MIN_ROOM_TOKENS) {
		return EMPTY_BLOCK;
	}
	const budget = room - approxTokens(TURN_HEADER) - 1;
	const kept: string[] = [];
	const ids: string[] = [];
	let used = 0;
	for (const line of result.text.split('\n')) {
		if (!line.trim()) {
			continue;
		}
		const match = RULE_LINE.exec(line);
		if (match && (alreadyShown?.has(match[1]) || ids.length >= maxRules)) {
			continue;
		}
		const cost = approxTokens(line) + 1;
		if (used + cost > budget) {
			break;
		}
		kept.push(line);
		used += cost;
		if (match) {
			ids.push(match[1]);
		}
	}
	if (ids.length === 0) {
		return EMPTY_BLOCK;
	}
	const text = `${TURN_HEADER}\n${kept.join('\n')}`;
	return { text, ruleIds: ids, tokens: approxTokens(text) };
}

export interface TurnQueryInput {
	task: string;
	activePaths?: string[];
	modeName?: string;
}

export interface TurnQueryDeps {
	service: KnowledgeService;
	stack: KnowledgeStack;
	ledger: RulesLedger;
	budgets: KnowledgeBudgets;
	signal?: AbortSignal;
	waitMs?: number;
}

/** A running (or skipped) per-turn query. `result()` can be awaited any number of times and always gives the same answer. */
export class TurnKnowledge {
	private readonly pending: Promise<KnowledgeResult | undefined>;
	readonly phase: KnowledgePhase | undefined;

	constructor(pending: Promise<KnowledgeResult | undefined>, phase?: KnowledgePhase) {
		this.pending = pending;
		this.phase = phase;
	}

	static skipped(): TurnKnowledge {
		return new TurnKnowledge(Promise.resolve(undefined));
	}

	result(): Promise<KnowledgeResult | undefined> {
		return this.pending;
	}
}

/** Starts the query. Never throws and never waits; the answer is read through `TurnKnowledge.result()`. */
export function startTurnQuery(deps: TurnQueryDeps, input: TurnQueryInput): TurnKnowledge {
	if (!shouldQueryTurn(input.task)) {
		return TurnKnowledge.skipped();
	}
	const phase = classifyPhase(input.task, input.modeName);
	const controller = new AbortController();
	deps.signal?.addEventListener('abort', () => controller.abort(), { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<undefined>(resolve => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(undefined);
		}, deps.waitMs ?? TURN_WAIT_MS);
		(timer as unknown as { unref?: () => void }).unref?.();
	});
	let query: Promise<KnowledgeResult | undefined>;
	try {
		query = Promise.resolve(deps.service.query({
			query: input.task.slice(0, MAX_QUERY_CHARS),
			stack: deps.stack,
			activePaths: input.activePaths?.slice(0, 8),
			phase,
			excludeIds: deps.ledger.shownIds(),
			tokenBudget: deps.budgets.turn,
			mode: 'push',
		}, controller.signal)).catch(() => undefined);
	} catch {
		query = Promise.resolve(undefined);
	}
	const raced = Promise.race([query, timeout]).finally(() => {
		if (timer) {
			clearTimeout(timer);
		}
	});
	return new TurnKnowledge(raced, phase);
}
