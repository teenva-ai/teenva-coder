/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { isTeenvaModelSelection } from '../../../../../teenva-agent/src/chat-selection.ts';
import { normalizeInjectionMode, type KnowledgeInjectionMode } from '../../../../../teenva-agent/src/knowledge/protocol.ts';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import { normalizePreRetrievalTokens } from './preRetrieval';

/** `auto` lets the server decide from the phase. `on` and `off` force the model's thinking. */
export type TeenvaReasoning = 'auto' | 'on' | 'off';

export const TEENVA_REASONING_SETTING = 'teenva.agent.reasoning';
export const TEENVA_TEMPERATURE_SETTING = 'teenva.agent.temperature';
export const TEENVA_CONTEXT_WINDOW_SETTING = 'teenva.agent.contextWindow';
export const TEENVA_FALLBACK_MODEL_SETTING = 'teenva.agent.fallbackModel';
export const TEENVA_PROMPT_ADDENDUM_SETTING = 'teenva.agent.promptAddendum';
export const TEENVA_TRIM_TOOLS_SETTING = 'teenva.agent.trimTools';

function read<T>(key: string): T | undefined {
	return vscode.workspace?.getConfiguration?.()?.get<T>(key);
}

export function teenvaReasoning(): TeenvaReasoning {
	const value = read<string>(TEENVA_REASONING_SETTING);
	return value === 'on' || value === 'off' ? value : 'auto';
}

/** The coder temperature the user set, or undefined for the server profile. Zero means "not set". */
export function teenvaTemperature(): number | undefined {
	const value = read<number>(TEENVA_TEMPERATURE_SETTING);
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(value, 2) : undefined;
}

/** The window the user capped the model at, or 0 to follow the server. */
export function teenvaContextWindowOverride(): number {
	const value = read<number>(TEENVA_CONTEXT_WINDOW_SETTING);
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

const INDEX_FILE_CAP_SETTING = 'teenva.agent.indexFileCap';
export const DEFAULT_INDEX_FILE_CAP = 40_000;

/** The most files the code index and the repository map scan. Clamped to 1,000 to 200,000. */
export function teenvaIndexFileCap(): number {
	const value = Number(read<number>(INDEX_FILE_CAP_SETTING));
	return Number.isFinite(value) && value > 0 ? Math.max(1_000, Math.min(200_000, Math.floor(value))) : DEFAULT_INDEX_FILE_CAP;
}

const PRE_RETRIEVAL_TOKENS_SETTING = 'teenva.agent.preRetrievalTokens';

/** Tokens of retrieved code handed to the model at the start of a turn. 6000 by default, 0 turns it off. */
export function teenvaPreRetrievalTokens(): number {
	return normalizePreRetrievalTokens(read<number>(PRE_RETRIEVAL_TOKENS_SETTING));
}

export const TEENVA_KNOWLEDGE_INJECTION_SETTING = 'teenva.agent.knowledgeInjection';

/**
 * How much of the Teenva Knowledge base reaches the model without it asking: `on` (default: protocol, stack digest,
 * rules for the task and the file being touched, detector findings, finish checklist), `digest-only` (protocol and
 * digest, nothing per turn) or `off` (prompts stay as they were before the knowledge base).
 */
export function teenvaKnowledgeInjection(): KnowledgeInjectionMode {
	return normalizeInjectionMode(read<string>(TEENVA_KNOWLEDGE_INJECTION_SETTING));
}

const REMOTE_ARCHITECTURE_SUMMARY_SETTING = 'teenva.agent.remoteArchitectureSummary';

/** Whether a signed-in user lets the Teenva backend write the architecture summary. Default on. */
export function teenvaRemoteArchitectureSummary(): boolean {
	return read<boolean>(REMOTE_ARCHITECTURE_SUMMARY_SETTING) !== false;
}

const BACKEND_BOOST_SETTING = 'teenva.agent.backendBoost';

/** The user's `teenva.agent.backendBoost` switch (default on). The env override lives in `teenvaBackendBoostEnabled`. */
export function teenvaBackendBoostSetting(): boolean {
	return read<boolean>(BACKEND_BOOST_SETTING) !== false;
}

const REMOTE_RERANK_MS_SETTING = 'teenva.agent.remoteRerankMs';

/**
 * The user's latency budget in milliseconds for backend retrieval help (rerank and result merge), or undefined
 * when unset. `0` turns it off. The env override and the default of 700 are applied in `resolveRemoteBudgetMs`.
 */
export function teenvaRemoteRerankMs(): number | undefined {
	const value = read<number>(REMOTE_RERANK_MS_SETTING);
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const REASONING_FLOW_SETTING = 'teenva.agent.reasoningFlow';

/** Whether the loop picks reasoning per step. Off unless switched on. A user's own `on` or `off` always wins. */
export function teenvaReasoningFlow(modelId: string | undefined): boolean {
	return !!modelId && isTeenvaModelSelection({ id: modelId, vendor: 'customendpoint' }) && teenvaReasoning() === 'auto' && read<boolean>(REASONING_FLOW_SETTING) === true;
}

const SHORT_PROMPT_SETTING = 'teenva.agent.shortPrompt';

/** Whether the Teenva model gets its own shorter base prompt. It relies on the working-style block, so it needs the coding-agent loop. */
export function teenvaShortPrompt(modelId: string | undefined): boolean {
	return !!modelId && isTeenvaModelSelection({ id: modelId, vendor: 'customendpoint' }) && read<boolean>(SHORT_PROMPT_SETTING) === true && useCopilotAgentLoop();
}

const REPLAY_REASONING_SETTING = 'teenva.agent.replayReasoning';

/** Whether the model gets its own earlier reasoning of this turn back on the next step. Only for the Teenva model. Default on. */
export function teenvaReplaysReasoning(modelId: string | undefined): boolean {
	return !!modelId && isTeenvaModelSelection({ id: modelId, vendor: 'customendpoint' }) && read<boolean>(REPLAY_REASONING_SETTING) !== false;
}

export function teenvaFallbackModel(): string | undefined {
	const value = read<string>(TEENVA_FALLBACK_MODEL_SETTING)?.trim();
	return value ? value : undefined;
}

/** `default` leaves the choice to the server profile. */
export function teenvaPromptAddendum(): string | undefined {
	const value = read<string>(TEENVA_PROMPT_ADDENDUM_SETTING)?.trim().toLowerCase();
	return value && value !== 'default' ? value : undefined;
}

/** On by default: leave out tool schemas the request cannot use. */
export function teenvaTrimTools(): boolean {
	return read<boolean>(TEENVA_TRIM_TOOLS_SETTING) !== false;
}

export const TEENVA_LOCAL_EMBEDDINGS_SETTING = 'teenva.agent.localEmbeddings';

/** On by default. Off means Coder neither downloads nor loads the local embedding model. */
export function teenvaLocalEmbeddings(): boolean {
	return read<boolean>(TEENVA_LOCAL_EMBEDDINGS_SETTING) !== false;
}
