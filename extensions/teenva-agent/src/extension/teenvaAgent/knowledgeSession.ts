/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { KnowledgeService } from '../../../../../teenva-agent/src/knowledge/api.ts';
import { approxTokens, BEST_PRACTICES_TOOL, type KnowledgeInjectionMode } from '../../../../../teenva-agent/src/knowledge/protocol.ts';
import { KnowledgeSession, knowledgeStateRelative, type ToolResultInfo } from '../../../../../teenva-agent/src/knowledge/session.ts';
import type { TurnKnowledge } from '../../../../../teenva-agent/src/knowledge/turn.ts';

/**
 * The editor side of the knowledge injection: one `KnowledgeSession` (ledger, digest, detectors) per chat session,
 * shared by the three places that touch the model's context:
 *
 *  - `agentPrompt.tsx`  -> `startKnowledgeTurn` / `renderKnowledgeTurn` (protocol + digest, task rules),
 *  - `CodingAgentTurn.settleToolResult` -> `knowledgeAfterTool` (rules for the file, detector findings),
 *  - `taskCompleteGate` -> `knowledgeFinishAdvice` (the advice-only checklist).
 *
 * Mode `off` creates nothing, reads nothing and returns empty strings, so the prompt stays byte-identical to what it
 * was before the knowledge base. Everything here is best effort and never throws.
 */

const MAX_SESSIONS = 16;
const PERSIST_DELAY_MS = 1_000;

interface Entry {
	key: string;
	session: KnowledgeSession;
	root: string;
	sessionId: string;
	lastQuery?: string;
	touched: number;
	timer?: ReturnType<typeof setTimeout>;
	dirty: boolean;
}

const entries = new Map<string, Entry>();
let injectedService: KnowledgeService | undefined;
let stateDir: ((root: string, sessionId: string) => string) | undefined;

/** Tests hand in a fake service. Passing `undefined` restores the bundled pack. Also forgets every session. */
export function setKnowledgeSessionServiceForTests(service: KnowledgeService | undefined): void {
	injectedService = service;
	resetKnowledgeSessions();
}

export function resetKnowledgeSessions(): void {
	for (const entry of entries.values()) {
		if (entry.timer) {
			clearTimeout(entry.timer);
		}
	}
	entries.clear();
}

/** The service for this host: the pack bundled with the extension (K4a's `ensureKnowledgePack`). */
async function resolveService(): Promise<KnowledgeService | undefined> {
	if (injectedService) {
		return injectedService;
	}
	try {
		const { ensureKnowledgePack } = await import('./knowledgePack');
		const service = await ensureKnowledgePack();
		// With no pack (a broken install) there are no rules to inject (v1 cards retired).
		return service.status().activeRules > 0 ? service : undefined;
	} catch {
		return undefined;
	}
}

function safeId(sessionId: string): string {
	return sessionId.replace(/[^\w.-]/g, '_').slice(0, 120) || 'session';
}

function stateFile(root: string, sessionId: string): string {
	return stateDir ? stateDir(root, sessionId) : path.join(root, knowledgeStateRelative(safeId(sessionId)));
}

function entryKey(root: string, sessionId: string): string {
	return `${root}\u0000${sessionId}`;
}

function touch(entry: Entry): void {
	entry.touched = Date.now();
	entries.delete(entry.key);
	entries.set(entry.key, entry);
	while (entries.size > MAX_SESSIONS) {
		const oldest = entries.keys().next().value;
		if (oldest === undefined) {
			break;
		}
		const dropped = entries.get(oldest);
		if (dropped?.timer) {
			clearTimeout(dropped.timer);
		}
		entries.delete(oldest);
	}
}

/**
 * The Teenva context block of a prompt, in one place for both the editor prompt and the tests. Order: stable context, then
 * the knowledge protocol and digest (stable for the session), then what changes per turn (retrieved code, the rules for
 * this task, backend boosts). With the knowledge parts empty (`off`) the result is exactly what it was before.
 */
export function assembleTeenvaContext(parts: { contextText?: string; knowledgeSystem?: string; retrieved?: string; knowledgeRules?: string; backendText?: string }): string {
	return [parts.contextText, parts.knowledgeSystem, parts.retrieved, parts.knowledgeRules, parts.backendText].filter(part => part).join('\n\n');
}

export interface KnowledgeTurnInput {
	root?: string;
	/** The chat session id. Without it nothing is injected (there is nowhere to keep the ledger). */
	sessionId?: string;
	mode: KnowledgeInjectionMode;
	/** The user's message of this turn. */
	query?: string;
	modeName?: string;
	historyLength: number;
	/** Names of the tools the model can call this turn. Chooses the protocol variant. */
	toolNames?: readonly string[];
	/** The model's prompt window in tokens. */
	window?: number;
	/** Workspace-relative paths of the open editor, so the task query prefers rules for that file. */
	activePaths?: string[];
}

export interface KnowledgeTurn {
	/** Protocol and digest. Stable for the session. Empty when off. */
	system: string;
	entry: Entry;
	handle?: TurnKnowledge;
}

function hasBestPractices(names: readonly string[] | undefined): boolean {
	return !!names?.some(name => name === BEST_PRACTICES_TOOL || name.endsWith(BEST_PRACTICES_TOOL));
}

/**
 * Opens (or finds) the session of this chat, refreshes the digest if a manifest changed and starts the per-turn query.
 * The query runs while the rest of the prompt is assembled; `renderKnowledgeTurn` reads it. Returns `undefined`
 * (and costs nothing) when the mode is `off`, there is no workspace or no usable service.
 */
export async function startKnowledgeTurn(input: KnowledgeTurnInput): Promise<KnowledgeTurn | undefined> {
	try {
		const { root, sessionId, mode } = input;
		if (mode === 'off' || !root || !sessionId) {
			return undefined;
		}
		const key = entryKey(root, sessionId);
		let entry = entries.get(key);
		if (entry && (entry.session.mode !== mode || !entry.session.active)) {
			// The setting changed: a new session, with the old ledger when there is one on disk.
			entries.delete(key);
			entry = undefined;
		}
		if (!entry) {
			const service = await resolveService();
			if (!service) {
				return undefined;
			}
			const session = new KnowledgeSession({ service, mode, window: input.window, workspaceRoot: root });
			try {
				session.restore(JSON.parse(await fsp.readFile(stateFile(root, sessionId), 'utf8')));
			} catch {
				// a new session has no state file
			}
			entry = { key, session, root, sessionId, touched: Date.now(), dirty: false };
		}
		touch(entry);
		entry.session.setHasTool(hasBestPractices(input.toolNames));
		await entry.session.refresh();
		entry.lastQuery = input.query;
		const turnKey = `${input.historyLength}:${input.query ?? ''}`;
		const handle = input.query
			? entry.session.turnKnowledge(turnKey, { task: input.query, modeName: input.modeName, activePaths: input.activePaths })
			: undefined;
		persistLater(entry);
		return { system: entry.session.systemBlock(), entry, handle };
	} catch {
		return undefined;
	}
}

/**
 * The "Rules that apply to this task" block, or an empty string. It shares the pre-retrieval budget: `retrieved` (the
 * block pre-retrieval already produced) is counted first and the rules get what is left.
 */
export async function renderKnowledgeTurn(turn: KnowledgeTurn | undefined, retrieved: string): Promise<string> {
	try {
		if (!turn?.handle) {
			return '';
		}
		const block = await turn.entry.session.renderTurn(turn.handle, approxTokens(retrieved));
		persistLater(turn.entry);
		return block.text;
	} catch {
		return '';
	}
}

function entryFor(root: string | undefined, sessionId: string | undefined): Entry | undefined {
	return root && sessionId ? entries.get(entryKey(root, sessionId)) : undefined;
}

/** Text to append to a tool result (empty when nothing applies). Never throws. */
export async function knowledgeAfterTool(root: string | undefined, sessionId: string | undefined, info: ToolResultInfo): Promise<string> {
	try {
		const entry = entryFor(root, sessionId);
		if (!entry) {
			return '';
		}
		const suffix = await entry.session.afterTool(info);
		persistLater(entry);
		return suffix;
	} catch {
		return '';
	}
}

export interface KnowledgeFinishInput {
	/** True when `task_complete` is refused, so the model reads the text. Otherwise only open findings are returned. */
	refused?: boolean;
	/** The turn id of the finish gate. Once per key. */
	key?: string;
	prompt?: string;
	changedFiles?: readonly string[];
	/** Chat session id (preferred with `root`). */
	sessionId?: string;
	/** Workspace root (preferred with `sessionId`). */
	root?: string;
}

/**
 * The advice-only checklist for a refused `task_complete`, or the open findings for one that goes through. Prefers `entryFor(root, sessionId)`; falls back to the
 * user's prompt of the turn, then the most recently used session.
 */
export function knowledgeFinishAdvice(input: KnowledgeFinishInput): string | undefined {
	try {
		const byKey = entryFor(input.root, input.sessionId);
		const all = [...entries.values()];
		const bySessionOnly = !byKey && input.sessionId
			? [...all].reverse().find(candidate => candidate.sessionId === input.sessionId)
			: undefined;
		const byPrompt = input.prompt === undefined
			? undefined
			: [...all].reverse().find(candidate => candidate.lastQuery === input.prompt);
		const entry = byKey ?? bySessionOnly ?? byPrompt ?? all[all.length - 1];
		if (!entry) {
			return undefined;
		}
		if (!input.refused) {
			return entry.session.openFindings();
		}
		const text = entry.session.finishChecklist({ key: input.key, changedFiles: input.changedFiles });
		if (text) {
			persistLater(entry);
		}
		return text;
	} catch {
		return undefined;
	}
}

/** Counters of the session of this chat, for the metrics line. */
export function knowledgeCounters(root: string | undefined, sessionId: string | undefined): Record<string, number> | undefined {
	const entry = entryFor(root, sessionId);
	if (!entry) {
		return undefined;
	}
	const { checklistShown, detectorFindings, attaches, turnBlocks } = entry.session.ledger.counters;
	return { knowledgeRulesShown: entry.session.ledger.shownIds().length, knowledgeChecklistShown: checklistShown, knowledgeDetectorFindings: detectorFindings, knowledgeAttaches: attaches, knowledgeTurnBlocks: turnBlocks };
}

function persistLater(entry: Entry): void {
	entry.dirty = true;
	if (entry.timer) {
		return;
	}
	entry.timer = setTimeout(() => {
		entry.timer = undefined;
		void persistNow(entry);
	}, PERSIST_DELAY_MS);
	(entry.timer as unknown as { unref?: () => void }).unref?.();
}

async function persistNow(entry: Entry): Promise<void> {
	if (!entry.dirty) {
		return;
	}
	entry.dirty = false;
	try {
		const file = stateFile(entry.root, entry.sessionId);
		await fsp.mkdir(path.dirname(file), { recursive: true });
		await fsp.writeFile(file, JSON.stringify(entry.session.toJSON()), 'utf8');
	} catch {
		// the ledger is a convenience; losing it only means a rule may be shown twice
	}
}

/** Writes every pending ledger now. For deactivation and tests. */
export async function flushKnowledgeSessions(): Promise<void> {
	await Promise.all([...entries.values()].map(entry => {
		if (entry.timer) {
			clearTimeout(entry.timer);
			entry.timer = undefined;
		}
		return persistNow(entry);
	}));
}

/** Tests keep their state files out of the workspace. */
export function setKnowledgeStateDirForTests(resolve: ((root: string, sessionId: string) => string) | undefined): void {
	stateDir = resolve;
}
