/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { fetchModelLimits, resolveModelLimits, type ModelLimits } from '../../../../../teenva-agent/src/model-limits.ts';
import { sessionStatus } from '../../../../../teenva-agent/src/session-status.ts';
import { formatMetricsSummary, parseMetricsJsonl, summarizeMetrics, type MetricsLine } from '../../../../../teenva-agent/src/turn-timing.ts';
import { workspaceSessionsDir } from '../../../../../teenva-agent/src/workspace-state.ts';
import { onTurnMetrics } from './sessionStatusBus';
import { teenvaContextWindowOverride } from './teenvaSettings';

/**
 * A status-bar entry for the current Teenva session: how full the context is, how fast the model decodes,
 * and a warning when time to first token or prompt size gets worse. Click it for the session report.
 */

const SHOW_METRICS_COMMAND = 'teenva.ai.showSessionMetrics';
const HISTORY_LINES = 60;
const SERVER_LIMITS_TTL_MS = 10 * 60 * 1000;
const BUILTIN_CHAT_URL = 'https://ai-api.teenvaai.in/api/v1/chat/completions';

let item: vscode.StatusBarItem | undefined;
let history: MetricsLine[] = [];
let activeSession = '';
let serverLimits: ModelLimits | undefined;
let serverLimitsAt = 0;

async function currentLimits(): Promise<ModelLimits> {
	if (Date.now() - serverLimitsAt > SERVER_LIMITS_TTL_MS) {
		serverLimitsAt = Date.now();
		const url = vscode.workspace.getConfiguration().get<string>('teenva.ai.baseUrl') || BUILTIN_CHAT_URL;
		serverLimits = (await fetchModelLimits(url)) ?? serverLimits;
	}
	return resolveModelLimits(serverLimits, teenvaContextWindowOverride());
}

async function refresh(): Promise<void> {
	if (!item) {
		return;
	}
	const limits = await currentLimits();
	const status = sessionStatus(history, limits.contextWindow);
	item.text = `$(pulse) ${status.text}`;
	item.tooltip = new vscode.MarkdownString(status.tooltip.replace(/\n/g, '  \n'));
	item.backgroundColor = status.warnings.length > 0 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
	item.show();
}

/** Text of the report: one block per recent session, newest first. */
export async function sessionMetricsReport(root: string, count = 5): Promise<string> {
	const dir = workspaceSessionsDir(root);
	let names: string[] = [];
	try {
		names = (await readdir(dir)).filter(name => name.endsWith('.metrics.jsonl')).sort();
	} catch {
		return 'No Teenva sessions have been recorded in this workspace yet.';
	}
	if (names.length === 0) {
		return 'No Teenva sessions have been recorded in this workspace yet.';
	}
	const blocks: string[] = [];
	for (const name of names.slice(-count).reverse()) {
		const lines = parseMetricsJsonl(await readFile(path.join(dir, name), 'utf8'));
		blocks.push(formatMetricsSummary(name, summarizeMetrics(lines)));
	}
	return blocks.join('\n\n');
}

function registerSessionStatus(): void {
	item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
	item.name = 'Teenva AI session';
	item.command = SHOW_METRICS_COMMAND;
	onTurnMetrics(event => {
		if (event.sessionId !== activeSession) {
			activeSession = event.sessionId;
			history = [];
		}
		history = [...history, event.line].slice(-HISTORY_LINES);
		void refresh();
	});
	vscode.workspace.onDidChangeConfiguration(change => {
		if (change.affectsConfiguration('teenva.agent.contextWindow')) {
			void refresh();
		}
	});
	vscode.commands.registerCommand(SHOW_METRICS_COMMAND, async () => {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (!root) {
			void vscode.window.showInformationMessage('Open a folder to see Teenva session metrics.');
			return;
		}
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# Teenva session metrics\n\n\`\`\`\n${await sessionMetricsReport(root)}\n\`\`\`\n` });
		await vscode.window.showTextDocument(document, { preview: true });
	});
}

registerSessionStatus();
