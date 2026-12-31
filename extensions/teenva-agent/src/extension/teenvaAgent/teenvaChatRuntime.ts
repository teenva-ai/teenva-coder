/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { probeModel } from '../../../../../teenva-agent/src/index.ts';
import { restoreCheckpointReport } from './checkpointLedger';
import { restoreNotice } from '../../../../../teenva-agent/src/checkpoint.ts';
import './codingAgentPlanGuard';
import './codingAgentFinishGate';
import './teenvaSessionStatus';
import { activityDraft, readActivityLog } from '../../../../../teenva-agent/src/activity-log.ts';
import { workspaceSessionsDir } from '../../../../../teenva-agent/src/workspace-state.ts';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Chat turns go through Copilot's participant handler.
 * This module only loads the plan-mode shell guard,
 * the finish gate, and the palette commands.
 */

const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';

interface ResolvedTeenvaModel {
	url: string;
	modelId: string;
	apiKey?: string;
}

async function resolveModel(modelId: string): Promise<ResolvedTeenvaModel | undefined> {
	let value: unknown;
	try {
		value = await vscode.commands.executeCommand(RESOLVE_COMMAND, modelId);
	} catch {
		return undefined;
	}
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	if (typeof record.url !== 'string' || typeof record.modelId !== 'string') {
		return undefined;
	}
	return {
		url: record.url,
		modelId: record.modelId,
		apiKey: typeof record.apiKey === 'string' && record.apiKey ? record.apiKey : undefined,
	};
}

let probeRegistered = false;

/** Palette command. Reports what the endpoint answered and does not edit teenvaAi.ts. */
function registerTeenvaProbeCommand(): void {
	if (probeRegistered) {
		return;
	}
	probeRegistered = true;
	vscode.commands.registerCommand('teenva.ai.probeModel', async () => {
		const resolved = await resolveModel('teenva-ai');
		if (!resolved) {
			void vscode.window.showWarningMessage('Teenva AI: Set Up Model before probing. teenvaAi.ts was not changed.');
			return;
		}
		const result = await probeModel({
			url: resolved.url,
			modelId: resolved.modelId,
			apiKey: resolved.apiKey,
		});
		void vscode.window.showInformationMessage(result.detail);
	});
	vscode.commands.registerCommand('teenva.ai.restoreCheckpoint', async (id?: string) => {
		const report = await restoreCheckpointReport(typeof id === 'string' ? id : undefined);
		const count = report?.restored;
		if (count === undefined) {
			void vscode.window.showInformationMessage('This request has no Teenva file checkpoint. The chat transcript was left in place.');
			return false;
		}
		const notice = restoreNotice(count, report?.warning);
		void (notice.warning ? vscode.window.showWarningMessage(notice.message) : vscode.window.showInformationMessage(notice.message));
		return true;
	});
	vscode.commands.registerCommand('teenva.ai.exportStepsDraft', async () => {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (!root) {
			void vscode.window.showWarningMessage('Open a folder to export the steps draft.');
			return;
		}
		const dir = workspaceSessionsDir(root);
		let newest = '';
		let newestTime = 0;
		try {
			for (const name of await readdir(dir)) {
				if (!name.endsWith('.activity.jsonl')) {
					continue;
				}
				const sessionId = name.slice(0, -'.activity.jsonl'.length);
				const lines = await readActivityLog(root, sessionId);
				const at = Date.parse(lines.at(-1)?.at ?? '') || 0;
				if (at >= newestTime) {
					newestTime = at;
					newest = sessionId;
				}
			}
		} catch {
			newest = '';
		}
		if (!newest) {
			void vscode.window.showInformationMessage('No activity log is available to export.');
			return;
		}
		const draft = activityDraft(await readActivityLog(root, newest));
		const file = path.join(dir, `${newest}.steps.md`);
		await mkdir(dir, { recursive: true });
		await writeFile(file, draft, 'utf8');
		void vscode.window.showInformationMessage(`Steps draft saved to ${file}`);
	});
}

registerTeenvaProbeCommand();
