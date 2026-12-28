/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { RuntimeGuardOptions } from '../../../../../teenva-agent/src/finish-guard.ts';

/** Block an edit to a file that was not read since it last changed, and a signature change with no usage lookup. One nudge each. */
export const TEENVA_GUARD_READ_BEFORE_EDIT = 'teenva.agent.guards.readBeforeEdit';
/** Before task_complete: name open todos and stated requirements the answer leaves out, and ask for a review of a large change. One nudge each. */
export const TEENVA_GUARD_FINISH_CHECKS = 'teenva.agent.guards.finishChecks';
/** After a rename, refuse `task_complete` once while the old name is still used in the workspace. */
export const TEENVA_GUARD_STALE_RENAMES = 'teenva.agent.guards.staleRenames';
/** Validate a plan before it is presented for approval. */
export const TEENVA_GUARD_PLAN_QUALITY = 'teenva.agent.guards.planQuality';

function enabled(key: string): boolean {
	// The package.json default is true. Only an explicit false turns a gate off.
	return vscode.workspace?.getConfiguration?.()?.get<boolean>(key) !== false;
}

/** Options for the shared `VerificationTracker`. Read when the turn starts, so a change applies to the next turn. */
export function codingAgentGuardOptions(): RuntimeGuardOptions {
	const readBeforeEdit = enabled(TEENVA_GUARD_READ_BEFORE_EDIT);
	// The gate runs in another module and cannot see the loop's edit calls, so the tracker publishes its edits.
	return { readBeforeEdit, referencesBeforeChange: readBeforeEdit, staleRenames: staleRenamesEnabled(), publishRenames: true };
}

export function staleRenamesEnabled(): boolean {
	return enabled(TEENVA_GUARD_STALE_RENAMES);
}

export function finishChecksEnabled(): boolean {
	return enabled(TEENVA_GUARD_FINISH_CHECKS);
}

export function planQualityEnabled(): boolean {
	return enabled(TEENVA_GUARD_PLAN_QUALITY);
}

/** Scan a script the model wrote, before a terminal command runs it. `TEENVA_SCRIPT_SCAN=0` turns it off too. */
export const TEENVA_GUARD_SCRIPT_SCAN = 'teenva.agent.guards.scriptScan';

export function scriptScanEnabled(): boolean {
	return !/^(0|false|off|no)$/i.test((process.env.TEENVA_SCRIPT_SCAN ?? '').trim()) && enabled(TEENVA_GUARD_SCRIPT_SCAN);
}

/** Before `task_complete`, ask once when todos are still not started or in progress. */
export const TEENVA_GUARD_OPEN_TODOS = 'teenva.agent.guards.openTodos';

export function openTodosEnabled(): boolean {
	return enabled(TEENVA_GUARD_OPEN_TODOS);
}

/** Run the finish checks when the model stops in Agent mode too, where `task_complete` is not offered. */
export const TEENVA_GUARD_AGENT_STOP_CHECKS = 'teenva.agent.guards.agentStopChecks';

export function agentStopChecksEnabled(): boolean {
	return enabled(TEENVA_GUARD_AGENT_STOP_CHECKS);
}

/** One review of a large change by the same model with fresh context. On unless switched off. */
export const TEENVA_GUARD_INDEPENDENT_REVIEW = 'teenva.agent.guards.independentReview';

export function independentReviewEnabled(): boolean {
	return enabled(TEENVA_GUARD_INDEPENDENT_REVIEW);
}

/** Short notes: reproduce a reported bug first, name the cause of a failed check, stop going in circles. */
export const TEENVA_GUARD_WORK_HABITS = 'teenva.agent.guards.workHabits';

export function workHabitsEnabled(): boolean {
	return enabled(TEENVA_GUARD_WORK_HABITS);
}

/** Cut a reply that repeats itself, and tell the model when it does the same step again and again. Covers every agent. */
export const TEENVA_GUARD_REPEATS = 'teenva.agent.guards.repeats';

export function repeatGuardEnabled(): boolean {
	return enabled(TEENVA_GUARD_REPEATS);
}

/** After a checkpoint restore, list the terminal commands that ran since and were not reverted. */
export const TEENVA_GUARD_CHECKPOINT_SIDE_EFFECTS = 'teenva.agent.guards.checkpointSideEffects';

export function checkpointSideEffectsEnabled(): boolean {
	return enabled(TEENVA_GUARD_CHECKPOINT_SIDE_EFFECTS);
}

/** Before `create_file` adds a component that looks like an existing one, block once and list the candidates. `TEENVA_COMPONENT_REUSE=0` also turns it off. */
export const TEENVA_GUARD_COMPONENT_REUSE = 'teenva.agent.guards.componentReuse';

export function componentReuseGuardEnabled(): boolean {
	return !/^(0|false|off|no)$/i.test((process.env.TEENVA_COMPONENT_REUSE ?? '').trim()) && enabled(TEENVA_GUARD_COMPONENT_REUSE);
}
