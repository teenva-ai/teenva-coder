/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import { PlanKnowledgeGate, PlanQualityGate, planModeBlockReason, planWarningNote } from '../../../../../teenva-agent/src/plan-guard.ts';
import { recordTerminalWrites, scriptRunBoundaryReason } from '../../../../../teenva-agent/src/script-ledger.ts';
import { toolBoundaryReason } from '../../../../../teenva-agent/src/workspace-boundary.ts';
import { planQualityEnabled, scriptScanEnabled } from './codingAgentGuardSettings';
import { allowOutsideWorkspace, useCopilotAgentLoop } from './copilotLoopSetting';
import { sessionScriptLedger } from './scriptLedger';

/** Workbench `runInTerminal` calls this before the shell starts. */
export const PLAN_MODE_TERMINAL_BLOCK_COMMAND = 'teenva.ai.planModeTerminalBlock';

/**
 * Ask mode refuses every shell command. Plan mode refuses a write, including
 * `bash -c "rm …"`. `planModeBlockReason` already walks wrapper scripts.
 * Other modes, and a disabled Copilot loop, leave the command alone.
 */
export function planModeTerminalBlock(command: string, modeName: string | undefined): string | undefined {
	if (!useCopilotAgentLoop()) {
		return undefined;
	}
	const mode = agentModeFromChatMode(modeName);
	if (mode === 'ask') {
		return 'Ask mode cannot run terminal commands.';
	}
	if (mode !== 'plan') {
		return undefined;
	}
	return planModeBlockReason(command);
}

/**
 * Shell commands that would write outside the open folders. `cwd` is the directory the terminal is
 * really in, so `mkdir x` from a terminal that is outside the workspace is caught too.
 */
export function terminalBoundaryBlock(command: string, cwd: string | undefined): string | undefined {
	if (!useCopilotAgentLoop() || allowOutsideWorkspace()) {
		return undefined;
	}
	const roots = (vscode.workspace?.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
	const direct = toolBoundaryReason(roots, 'run_in_terminal', { command, cwd });
	if (direct || !scriptScanEnabled() || roots.length === 0) {
		return direct;
	}
	// A script the model wrote this session (or writes in this same command) is judged before it runs.
	const start = cwd ?? roots[0]!;
	const script = scriptRunBoundaryReason(roots, command, start, { ledger: sessionScriptLedger });
	if (!script) {
		recordTerminalWrites(sessionScriptLedger, command, start);
	}
	return script;
}

/** The workbench plan review tool calls this before it shows a plan to the user. */
export const PLAN_QUALITY_CHECK_COMMAND = 'teenva.ai.planQualityCheck';

export interface PlanQualityResult {
	/** Set when the plan must be fixed. The tool returns it to the model instead of showing the plan. */
	message?: string;
	/** Set when the plan is shown with open issues after two repairs. */
	note?: string;
}

const planGates = new Map<string, PlanQualityGate>();
const planKnowledgeGates = new Map<string, PlanKnowledgeGate>();
const MAX_PLAN_GATES = 32;

function planKnowledgeGateFor(key: string): PlanKnowledgeGate {
	let gate = planKnowledgeGates.get(key);
	if (!gate) {
		gate = new PlanKnowledgeGate();
		planKnowledgeGates.set(key, gate);
		if (planKnowledgeGates.size > MAX_PLAN_GATES) {
			planKnowledgeGates.delete(planKnowledgeGates.keys().next().value as string);
		}
	}
	return gate;
}

/** Record a successful best_practices (or system-design rule ids) for the plan-mode knowledge gate (7.3.F1). */
export function notePlanKnowledgeHit(key: string | undefined, ruleIds?: readonly string[]): void {
	if (!useCopilotAgentLoop() || !planQualityEnabled()) {
		return;
	}
	const gate = planKnowledgeGateFor(key ?? 'default');
	if (ruleIds && ruleIds.length > 0) {
		gate.noteRuleIds(ruleIds);
	} else {
		gate.noteBestPractices();
	}
}

/**
 * Validates a plan. A plan is sent back at most twice per `key` (one chat turn), then shown with a note.
 * Returns undefined when the plan is fine or the check is off. Pure apart from the per-key counter.
 * Also requires one system-design knowledge hit before the first acceptance (7.3.F1).
 */
export function planQualityCheck(plan: string, key: string | undefined): PlanQualityResult | undefined {
	if (!useCopilotAgentLoop() || !planQualityEnabled()) {
		return undefined;
	}
	const id = key ?? 'default';
	const knowledgeVerdict = planKnowledgeGateFor(id).review();
	if (!knowledgeVerdict.accept) {
		return { message: knowledgeVerdict.message };
	}
	let gate = planGates.get(id);
	if (!gate) {
		gate = new PlanQualityGate();
		planGates.set(id, gate);
		if (planGates.size > MAX_PLAN_GATES) {
			planGates.delete(planGates.keys().next().value as string);
		}
	}
	const verdict = gate.review(plan);
	if (!verdict.accept) {
		return { message: verdict.message };
	}
	planGates.delete(id);
	planKnowledgeGates.delete(id);
	const warnings = [...(knowledgeVerdict.warnings ?? []), ...(verdict.warnings ?? [])];
	return warnings.length > 0 ? { note: planWarningNote(warnings) } : undefined;
}

let registered = false;

export function registerPlanModeTerminalGuard(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.commands.registerCommand(PLAN_MODE_TERMINAL_BLOCK_COMMAND, (command: unknown, modeName: unknown, cwd: unknown) => {
		const text = typeof command === 'string' ? command : '';
		return planModeTerminalBlock(text, typeof modeName === 'string' ? modeName : undefined)
			?? terminalBoundaryBlock(text, typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined);
	});
}

registerPlanModeTerminalGuard();

let qualityRegistered = false;

export function registerPlanQualityCheck(): void {
	if (qualityRegistered) {
		return;
	}
	qualityRegistered = true;
	vscode.commands.registerCommand(PLAN_QUALITY_CHECK_COMMAND, (input: unknown) => {
		const record = input && typeof input === 'object' ? input as { plan?: unknown; key?: unknown } : {};
		return typeof record.plan === 'string' ? planQualityCheck(record.plan, typeof record.key === 'string' ? record.key : undefined) : undefined;
	});
}

registerPlanQualityCheck();
