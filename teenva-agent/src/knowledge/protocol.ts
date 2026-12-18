/**
 * The knowledge protocol (K4b): the fixed text that tells ANY model what the Teenva rules are and how to use them, and
 * the token budgets that follow the model window.
 *
 * The text is the same for every model and never changes within a session (prompt-cache friendly). Two variants exist:
 * with the `best_practices` tool and without it (hosts or modes that do not offer the tool).
 */

import type { KnowledgeDigest, KnowledgeService, KnowledgeStack } from './api.ts';

export const BEST_PRACTICES_TOOL = 'best_practices';

/**
 * Minimum tokens reserved for the per-turn rules block inside the shared 15% window with pre-retrieval.
 * Charged from that share so a saturated retrieved-code block cannot starve task rules.
 */
export const MIN_TURN_FLOOR = 80;

/** `on`: protocol, digest, file and per-turn rules, detectors, finish checklist. `digest-only`: protocol and digest. `off`: nothing. */
export type KnowledgeInjectionMode = 'on' | 'digest-only' | 'off';

export function normalizeInjectionMode(value: unknown, fallback: KnowledgeInjectionMode = 'on'): KnowledgeInjectionMode {
	return value === 'on' || value === 'digest-only' || value === 'off' ? value : fallback;
}

const HEADING = '## Engineering rules (Teenva knowledge)';

const RULES_LINE = 'Rules have ids such as SEC-INJ-001 (must = required, should = default, may = option; severity block, warn or hint). The ids and wording are authoritative. A rule that defers to the project gives way to the project\'s own conventions and instructions.';

const TOOL_LINE = 'Before you write code in a new area, when you review, or when unsure, call best_practices with a short query.';

const CITE_LINE = 'When you rely on a rule or deviate from it, name its id in your reply.';

/** About 120 tokens. */
export const KNOWLEDGE_PROTOCOL = [HEADING, RULES_LINE, `${TOOL_LINE} ${CITE_LINE}`].join('\n');

/** The same without any mention of the tool, for hosts and modes that do not offer it. About 90 tokens. */
export const KNOWLEDGE_PROTOCOL_NO_TOOL = [HEADING, RULES_LINE, CITE_LINE].join('\n');

export function protocolBlock(hasTool: boolean): string {
	return hasTool ? KNOWLEDGE_PROTOCOL : KNOWLEDGE_PROTOCOL_NO_TOOL;
}

export function approxTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

export interface KnowledgeBudgets {
	/** Digest in the system prompt. */
	digest: number;
	/** Per-turn "Rules that apply to this task" block, before it is trimmed to what pre-retrieval left. */
	turn: number;
	turnMaxRules: number;
	/** One glob attach to a tool result. */
	attach: number;
	attachMaxRules: number;
	/** Hard share of the window for the protocol and the digest together. */
	systemShare: number;
}

const SMALL_WINDOW = 8_192;
const LARGE_WINDOW = 32_768;

function lerp(window: number, small: number, large: number): number {
	if (window <= SMALL_WINDOW) {
		return small;
	}
	if (window >= LARGE_WINDOW) {
		return large;
	}
	const t = (window - SMALL_WINDOW) / (LARGE_WINDOW - SMALL_WINDOW);
	return Math.round((small + (large - small) * t) / 10) * 10;
}

/** About 8k tokens: digest 250, one per-turn rule. 32k and up: digest 700, per-turn 400. In between: linear. */
export function knowledgeBudgets(window: number): KnowledgeBudgets {
	const w = Number.isFinite(window) && window > 0 ? window : 128_000;
	const systemShare = Math.floor(w * 0.08);
	return {
		digest: lerp(w, 250, 700),
		// Never below MIN_TURN_FLOOR: the shared window always leaves that much for turn rules when knowledge is on.
		turn: Math.max(MIN_TURN_FLOOR, Math.min(lerp(w, 110, 400), Math.floor(w * 0.05))),
		turnMaxRules: w <= SMALL_WINDOW ? 1 : w < LARGE_WINDOW ? 2 : 4,
		attach: w <= SMALL_WINDOW ? 150 : 300,
		attachMaxRules: w <= SMALL_WINDOW ? 1 : 2,
		systemShare,
	};
}

export interface SystemKnowledge {
	/** Protocol and digest, or an empty string when there is nothing to say. Stable for a given stack, window and variant. */
	text: string;
	digestIds: string[];
	tokens: { protocol: number; digest: number };
}

const EMPTY: SystemKnowledge = { text: '', digestIds: [], tokens: { protocol: 0, digest: 0 } };

/**
 * The block placed after the core instructions and before anything volatile. It depends only on the stack, the window and
 * the tool variant, never on the task, so a prompt cache keeps hitting it.
 */
export function buildSystemKnowledge(input: { service: KnowledgeService | undefined; stack: KnowledgeStack; window: number; hasTool: boolean }): SystemKnowledge {
	const { service } = input;
	if (!service) {
		return EMPTY;
	}
	const budgets = knowledgeBudgets(input.window);
	const protocol = protocolBlock(input.hasTool);
	const protocolTokens = approxTokens(protocol);
	const room = Math.max(0, Math.min(budgets.digest, budgets.systemShare - protocolTokens - 16));
	let digest: KnowledgeDigest | undefined;
	if (room >= 60) {
		try {
			digest = service.digest(input.stack, room);
		} catch {
			digest = undefined;
		}
	}
	const digestText = digest?.text.trim() ?? '';
	if (!digestText) {
		return { text: protocol, digestIds: [], tokens: { protocol: protocolTokens, digest: 0 } };
	}
	const section = `Rule digest for this stack:\n${digestText}`;
	return {
		text: `${protocol}\n\n${section}`,
		digestIds: digest?.ruleIds ?? [],
		tokens: { protocol: protocolTokens, digest: approxTokens(section) },
	};
}
