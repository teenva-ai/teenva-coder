/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { BackendBoost } from '../../../../../teenva-agent/src/backend-boost.ts';
import { repoIdFor, resolveRemote } from './codeIndexSync';
import { ensureKnowledgePack } from './knowledgePack';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { teenvaBackendBoostSetting } from './teenvaSettings';
import {
	ErrorFixTracker,
	OverviewCache,
	PlanSync,
	RequirementsPrePass,
	formatResumeBlock,
	guidanceText,
	loadResumePlan,
	overviewNotes,
	planFromToolCall,
	shouldAnalyzeRequirements,
	type LocalGuidance,
	type ToolObservation,
} from './teenvaBackendFlows';

/**
 * Wiring of the editor to the Teenva backend's coding-intelligence boosts. Everything here is additive: with no
 * account, the setting off, `TEENVA_BACKEND_BOOST=off`, or any backend failure, the local behaviour is unchanged and
 * nothing is shown to the user. See `teenvaBackendFlows.ts` for the logic and `.tmp/section4-plan.md` for the design.
 */

/** `TEENVA_BACKEND_BOOST=off` (also `0`, `false`, `no`) forces the local path for A/B runs. It wins over the setting. */
export function teenvaBackendBoostEnabled(): boolean {
	if (/^(off|0|false|no)$/i.test((process.env.TEENVA_BACKEND_BOOST ?? '').trim())) {
		return false;
	}
	return teenvaBackendBoostSetting();
}

let boost: BackendBoost | undefined;
let authListener: { dispose(): void } | undefined;
let lastSignedIn: boolean | undefined;

/** The one `BackendBoost` for the editor: lazily created, 5 minute capability cache, honours the setting. */
export function getBackendBoost(): BackendBoost {
	if (!boost) {
		boost = new BackendBoost(resolveRemote, { enabled: teenvaBackendBoostEnabled });
		try {
			// Signing in or out elsewhere: forget what the server said. Absent in some hosts, so optional.
			authListener = vscode.authentication?.onDidChangeSessions?.(() => resetBackendBoost());
		} catch {
			authListener = undefined;
		}
	}
	return boost;
}

/** Forget the cached capabilities (sign-in state changed). */
export function resetBackendBoost(): void {
	boost?.reset();
}

/** Replace the singleton. Pass undefined to drop it. For tests. */
export function setBackendBoostForTests(replacement: BackendBoost | undefined): void {
	authListener?.dispose();
	authListener = undefined;
	boost = replacement;
	lastSignedIn = undefined;
	sessionBlocks.clear();
	prePass = new RequirementsPrePass();
	overviews.clear();
	planSync = undefined;
	trackers.clear();
}

/** Cheap check done once per new task: a sign-in or sign-out since the last look drops the capability cache. */
async function noteSignInState(): Promise<void> {
	const signedIn = !!(await resolveRemote().catch(() => undefined));
	if (lastSignedIn !== undefined && lastSignedIn !== signedIn) {
		resetBackendBoost();
	}
	lastSignedIn = signedIn;
}

// ---------------------------------------------------------------------------------------------
// Local twin of the error-signature lookup: pack pull on debugging rules (v1 cards retired)
// ---------------------------------------------------------------------------------------------

/**
 * Keep a short hint from a formatted knowledge block: the first `[id] …` line plus its indented body lines,
 * without a trailing `source:` line. Works for pack rule lines and legacy card formatting.
 */
export function firstCardHint(formatted: string | undefined): string | undefined {
	if (!formatted) {
		return undefined;
	}
	const lines = formatted.split('\n');
	const start = lines.findIndex(line => /^\[[^\]]+\]/.test(line));
	if (start < 0) {
		return undefined;
	}
	const card = [lines[start]];
	for (const line of lines.slice(start + 1)) {
		if (!/^\s/.test(line)) {
			break;
		}
		if (!/^\s+source:/.test(line)) {
			card.push(line.trim());
		}
	}
	return card.join(' ');
}

const defaultLocalGuidance: LocalGuidance = async error => {
	try {
		const service = await ensureKnowledgePack();
		if (!service.hasPack()) {
			return undefined;
		}
		const text = error.replace(/\s+/g, ' ').trim().slice(0, 400);
		if (!text) {
			return undefined;
		}
		const result = await service.query({
			query: text,
			topics: ['debugging'],
			mode: 'pull',
			limit: 1,
			tokenBudget: 200,
		});
		return firstCardHint(result.text);
	} catch {
		return undefined;
	}
};
let localGuidance: LocalGuidance | undefined = defaultLocalGuidance;

/** Back to the bundled knowledge. */
export function resetLocalErrorGuidance(): void {
	localGuidance = defaultLocalGuidance;
}

/** Replace the local error guidance (undefined: none). Tests use this; the default is the bundled knowledge. */
export function setLocalErrorGuidance(fn: ((error: string) => unknown) | undefined): void {
	localGuidance = fn ? (async error => guidanceText(await fn(error))) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Per-turn context: unfinished plan (4.3) and requirements (4.1)
// ---------------------------------------------------------------------------------------------

let prePass = new RequirementsPrePass();
const sessionBlocks = new Map<string, Promise<string>>();
const SESSION_BLOCKS_MAX = 24;

export interface BackendTurnInput {
	root: string | undefined;
	query: string | undefined;
	modeName?: string;
	/** Earlier turns in this conversation. Zero means the session just started. */
	historyLength: number;
	isContinuation?: boolean;
	/** Stable id of the conversation, so the plan block is computed once per session. */
	sessionKey?: string;
	/** Receives the requirements when they were not ready in time. */
	onLate?: (pending: Promise<string>) => void;
}

/**
 * Blocks for the agent prompt of one turn: the unfinished plan of an earlier session (a new conversation only) and
 * the server's requirements for a new, non-trivial task. The prompt re-renders on every tool round, so both are
 * cached: a render never waits twice, and the requirements wait is at most 6 seconds on the first render. Returns ''
 * when there is nothing to add. Never throws.
 */
export async function teenvaBackendTurnText(input: BackendTurnInput): Promise<string> {
	try {
		const root = input.root;
		if (!root || !useCopilotAgentLoop() || agentModeIsAsk(input.modeName)) {
			return '';
		}
		const repoId = repoIdFor(root);
		const blocks: Array<Promise<string>> = [];
		if (input.historyLength === 0 && !input.isContinuation) {
			blocks.push(resumeBlockFor(root, repoId, input.sessionKey ?? root, input.query));
		}
		if (teenvaBackendBoostEnabled() && shouldAnalyzeRequirements({ query: input.query, modeName: input.modeName, isContinuation: input.isContinuation }).run) {
			blocks.push(requirementsBlockFor(root, repoId, input.query!, input.onLate));
		}
		const parts = (await Promise.all(blocks)).filter(part => part.length > 0);
		return parts.join('\n\n');
	} catch {
		return '';
	}
}

function agentModeIsAsk(modeName: string | undefined): boolean {
	return (modeName ?? '').trim().toLowerCase() === 'ask';
}

function resumeBlockFor(root: string, repoId: string, sessionKey: string, query?: string): Promise<string> {
	const key = `${root}\u0000${sessionKey}\u0000${query ?? ''}`;
	let block = sessionBlocks.get(key);
	if (!block) {
		block = (async () => {
			const plan = await loadResumePlan(root, repoId, getBackendBoost(), undefined, query);
			if (plan) {
				getPlanSync().adopt(root, plan.plan_id);
			}
			return formatResumeBlock(plan);
		})().catch(() => '');
		sessionBlocks.set(key, block);
		while (sessionBlocks.size > SESSION_BLOCKS_MAX) {
			const oldest = sessionBlocks.keys().next().value;
			if (oldest === undefined) {
				break;
			}
			sessionBlocks.delete(oldest);
		}
	}
	return block;
}

async function requirementsBlockFor(root: string, repoId: string, query: string, onLate?: (pending: Promise<string>) => void): Promise<string> {
	await noteSignInState();
	const known = overviews.peek(root)?.overview;
	const summary = known ? overviewNotes(known, { hasGraph: false, hasSummary: false }).join('\n') : undefined;
	return prePass.run(getBackendBoost(), `${root}\u0000${repoId}\u0000${query.trim().slice(0, 2000)}`, query, summary, undefined, onLate);
}

// ---------------------------------------------------------------------------------------------
// Project overview (4.2): notes for the repository map
// ---------------------------------------------------------------------------------------------

const overviews = new OverviewCache();

/**
 * Architecture notes from the backend's cached overview, for `architectureNotes` of the repository map. Only fills
 * what the local graph lacks. Waits at most 1.5 seconds on the first call of an hour; a later arrival calls
 * `onLate` so the caller can rebuild its map. Empty without an account, with the setting off, or on any failure.
 */
export async function backendOverviewNotes(root: string, local: { hasGraph: boolean; hasSummary: boolean }, onLate?: () => void): Promise<string[]> {
	try {
		if (!teenvaBackendBoostEnabled()) {
			return [];
		}
		const overview = await overviews.get(getBackendBoost(), root, repoIdFor(root), undefined, onLate ? () => onLate() : undefined);
		return overviewNotes(overview, local);
	} catch {
		return [];
	}
}

// ---------------------------------------------------------------------------------------------
// Tool results: plan saves (4.3) and known fixes (4.8)
// ---------------------------------------------------------------------------------------------

let planSync: PlanSync | undefined;
const trackers = new Map<string, ErrorFixTracker>();
const TRACKERS_MAX = 20;

function getPlanSync(): PlanSync {
	planSync ??= new PlanSync({ boost: getBackendBoost });
	return planSync;
}

function trackerFor(sessionId: string): ErrorFixTracker {
	let tracker = trackers.get(sessionId);
	if (!tracker) {
		tracker = new ErrorFixTracker({ boost: getBackendBoost, local: () => localGuidance });
		trackers.set(sessionId, tracker);
		while (trackers.size > TRACKERS_MAX) {
			const oldest = trackers.keys().next().value;
			if (oldest === undefined) {
				break;
			}
			trackers.delete(oldest);
		}
	}
	return tracker;
}

/**
 * Called by the loop with each settled tool result (redacted text). Saves the todo list when it changed and, on the
 * second similar failure of a check, returns one "Known fix" line for the caller to append to the result. Never
 * throws; the hint lookup is capped at 2.5 seconds.
 */
export async function observeBackendToolResult(sessionId: string, root: string | undefined, observation: ToolObservation): Promise<string | undefined> {
	try {
		if (root && !observation.failed) {
			const plan = planFromToolCall(observation.name, observation.arguments);
			if (plan) {
				getPlanSync().note(root, repoIdFor(root), plan);
			}
		}
		return await trackerFor(sessionId || 'session').observe(observation);
	} catch {
		return undefined;
	}
}

/** Write any plan still waiting for its debounce, for example when the extension shuts down. */
export async function flushBackendPlans(): Promise<void> {
	await planSync?.flush();
}
