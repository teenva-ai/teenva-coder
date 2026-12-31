/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import {
	createLocalEmbedder,
	installFromFolder,
	installModel,
	localModelReady,
	modelInstalled,
	platformSupported,
	removeModel,
	type Embedder,
} from '../../../../../teenva-agent/src/index.ts';
import { teenvaLocalEmbeddings } from './teenvaSettings';

let status: vscode.StatusBarItem | undefined;
let abort: AbortController | undefined;
let ready = false;
let started = false;
let extensionRoot = '';
const readyListeners = new Set<() => void>();

export function onLocalEmbeddingsReady(listener: () => void): void {
	readyListeners.add(listener);
}

export function localEmbeddingsReady(): boolean {
	return ready && teenvaLocalEmbeddings();
}

export function editorEmbedder(): Embedder {
	return createLocalEmbedder({
		helperPath: path.join(extensionRoot, 'dist', 'embedHelper.js'),
		enabled: teenvaLocalEmbeddings() && platformSupported(),
		ready: () => localEmbeddingsReady(),
	});
}

export function startLocalEmbeddings(context: vscode.ExtensionContext): void {
	extensionRoot = context.extensionPath;
	context.subscriptions.push(
		vscode.commands.registerCommand('teenva.ai.installEmbeddingModel', () => installNow(true)),
		vscode.commands.registerCommand('teenva.ai.removeEmbeddingModel', () => removeNow()),
		vscode.commands.registerCommand('teenva.ai.installEmbeddingModelFromFolder', () => installFolder()),
		vscode.commands.registerCommand('teenva.ai.cancelEmbeddingDownload', () => cancelDownload()),
		vscode.commands.registerCommand('teenva.ai.skipEmbeddingDownload', () => skipDownload()),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('teenva.agent.localEmbeddings')) {
				void refreshReady();
			}
		}),
	);
	void boot();
}

export async function ensureEmbeddingInstall(): Promise<void> {
	if (!started) {
		started = true;
		await boot();
	}
}

async function boot(): Promise<void> {
	await refreshReady();
	if (ready || !teenvaLocalEmbeddings() || !platformSupported()) {
		return;
	}
	void installNow(false);
}

async function refreshReady(): Promise<void> {
	ready = teenvaLocalEmbeddings() && await localModelReady();
}

async function installNow(manual: boolean): Promise<void> {
	if (!platformSupported()) {
		if (manual) {
			void vscode.window.showInformationMessage('The local embedding model needs Apple silicon, Windows or Linux. Other search still works.');
		}
		return;
	}
	if (!teenvaLocalEmbeddings() && !manual) {
		return;
	}
	if (manual && !teenvaLocalEmbeddings()) {
		await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', true, vscode.ConfigurationTarget.Global);
	}
	abort?.abort();
	abort = new AbortController();
	showProgress(0, 1);
	const result = await installModel({
		enabled: true,
		serverBase: serverBase(),
		signal: abort.signal,
		onProgress: progress => showProgress(progress.received, progress.total),
	});
	if (result.ok) {
		ready = true;
		hideProgress();
		for (const listener of readyListeners) {
			listener();
		}
		if (manual) {
			void vscode.window.showInformationMessage('The embedding model is installed.');
		}
		return;
	}
	hideProgress();
	if (result.reason === 'cancelled' || result.reason === 'off' || result.reason === 'busy') {
		return;
	}
	if (manual && result.reason) {
		void vscode.window.showWarningMessage(`The embedding model was not installed (${result.reason}).`);
	}
}

async function cancelDownload(): Promise<void> {
	abort?.abort();
	hideProgress();
}

async function skipDownload(): Promise<void> {
	abort?.abort();
	hideProgress();
	await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', false, vscode.ConfigurationTarget.Global);
}

async function removeNow(): Promise<void> {
	abort?.abort();
	await removeModel();
	ready = false;
	await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', false, vscode.ConfigurationTarget.Global);
	hideProgress();
	void vscode.window.showInformationMessage('The embedding model was removed.');
}

async function installFolder(): Promise<void> {
	const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Install' });
	const folder = picked?.[0]?.fsPath;
	if (!folder) {
		return;
	}
	const result = await installFromFolder(folder);
	if (!result.ok) {
		void vscode.window.showWarningMessage(`The folder did not contain a matching model (${result.reason ?? 'folder'}).`);
		return;
	}
	await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', true, vscode.ConfigurationTarget.Global);
	ready = await modelInstalled();
	void vscode.window.showInformationMessage('The embedding model was installed from the folder.');
}

function showProgress(received: number, total: number): void {
	if (!status) {
		status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40);
		}
	const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
	status.text = `$(cloud-download) Embedding model ${pct}%`;
	status.tooltip = 'Click to cancel. Use Teenva: Skip Embedding Model Download to turn the feature off.';
	status.command = 'teenva.ai.cancelEmbeddingDownload';
	status.show();
}

function hideProgress(): void {
	status?.hide();
}

function serverBase(): string {
	return 'https://ai-api.teenvaai.in';
}
