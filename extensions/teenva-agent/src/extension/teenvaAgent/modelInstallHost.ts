/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import * as vscode from 'vscode';
import {
	ByteRate,
	createLocalEmbedder,
	formatByteSize,
	formatDownloadSpeed,
	installFromFolder,
	installModel,
	localModelReady,
	modelInstalled,
	platformSupported,
	removeModel,
	type Embedder,
} from '../../../../../teenva-agent/src/index.ts';
import { teenvaLocalEmbeddings } from './teenvaSettings';

type DownloadPhase = 'idle' | 'downloading' | 'checking' | 'installed' | 'failed' | 'cancelled' | 'off' | 'unsupported';

interface DownloadView {
	phase: DownloadPhase;
	received: number;
	total: number;
	file: string;
	speed: number;
	detail: string;
}

let status: vscode.StatusBarItem | undefined;
let channel: vscode.OutputChannel | undefined;
let abort: AbortController | undefined;
let ready = false;
let started = false;
let extensionRoot = '';
let lastPaint = 0;
const rate = new ByteRate();
const readyListeners = new Set<() => void>();
const view: DownloadView = {
	phase: 'idle',
	received: 0,
	total: 0,
	file: '',
	speed: 0,
	detail: '',
};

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
	channel = vscode.window.createOutputChannel('Teenva Embedding Model');
	context.subscriptions.push(
		channel,
		vscode.commands.registerCommand('teenva.ai.embeddingModelStatus', () => showStatus(true)),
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
	if (ready) {
		setView('installed', 'The embedding model is installed.');
		return;
	}
	if (!teenvaLocalEmbeddings()) {
		setView('off', 'Local embeddings are turned off.');
		return;
	}
	if (!platformSupported()) {
		setView('unsupported', 'This computer cannot run the local embedding model.');
		return;
	}
	void installNow(false);
}

async function refreshReady(): Promise<void> {
	ready = teenvaLocalEmbeddings() && await localModelReady();
}

async function installNow(manual: boolean): Promise<void> {
	if (!platformSupported()) {
		setView('unsupported', 'The local embedding model needs Apple silicon, Windows or Linux. Other search still works.');
		if (manual) {
			void vscode.window.showInformationMessage(view.detail);
			showStatus(true);
		}
		return;
	}
	if (!teenvaLocalEmbeddings() && !manual) {
		setView('off', 'Local embeddings are turned off.');
		return;
	}
	if (manual && !teenvaLocalEmbeddings()) {
		await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', true, vscode.ConfigurationTarget.Global);
	}
	abort?.abort();
	abort = new AbortController();
	rate.reset();
	view.received = 0;
	view.total = 0;
	view.file = '';
	view.speed = 0;
	setView('downloading', 'Downloading the embedding model from the Teenva server.');
	showProgress();
	showStatus(false);
	const result = await installModel({
		enabled: true,
		serverBase: serverBase(),
		signal: abort.signal,
		onProgress: progress => {
			view.received = progress.received;
			view.total = progress.total;
			view.file = progress.file;
			view.speed = rate.update(progress.received);
			view.phase = progress.file === 'checking files' ? 'checking' : 'downloading';
			view.detail = view.phase === 'checking' ? 'Checking the downloaded files.' : 'Downloading the embedding model from the Teenva server.';
			paint(false);
		},
	});
	if (result.ok) {
		ready = true;
		setView('installed', 'The embedding model is installed.');
		hideProgress();
		paint(true);
		for (const listener of readyListeners) {
			listener();
		}
		if (manual) {
			void vscode.window.showInformationMessage('The embedding model is installed.');
		}
		return;
	}
	hideProgress();
	if (result.reason === 'cancelled') {
		setView('cancelled', 'The download was cancelled. It will try again the next time Coder starts.');
		paint(true);
		return;
	}
	if (result.reason === 'off' || result.reason === 'busy') {
		setView(result.reason === 'off' ? 'off' : 'idle', result.reason === 'busy' ? 'Another window is already downloading the model.' : 'Local embeddings are turned off.');
		paint(true);
		return;
	}
	setView('failed', `The embedding model was not installed (${result.reason ?? 'download'}). Coder will try again the next time it starts.`);
	paint(true);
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
	setView('off', 'Local embeddings are turned off.');
	paint(true);
}

async function removeNow(): Promise<void> {
	abort?.abort();
	await removeModel();
	ready = false;
	await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', false, vscode.ConfigurationTarget.Global);
	hideProgress();
	setView('off', 'The embedding model was removed.');
	paint(true);
	void vscode.window.showInformationMessage('The embedding model was removed.');
}

async function installFolder(): Promise<void> {
	const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Install' });
	const folder = picked?.[0]?.fsPath;
	if (!folder) {
		return;
	}
	setView('checking', 'Installing the embedding model from the chosen folder.');
	paint(true);
	const result = await installFromFolder(folder);
	if (!result.ok) {
		setView('failed', `The folder did not contain a matching model (${result.reason ?? 'folder'}).`);
		paint(true);
		void vscode.window.showWarningMessage(view.detail);
		return;
	}
	await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', true, vscode.ConfigurationTarget.Global);
	ready = await modelInstalled();
	setView(ready ? 'installed' : 'failed', ready ? 'The embedding model was installed from the folder.' : 'The folder install finished, but the model files are incomplete.');
	paint(true);
	void vscode.window.showInformationMessage(view.detail);
}

function showProgress(): void {
	if (!status) {
		status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40);
	}
	status.command = 'teenva.ai.embeddingModelStatus';
	status.show();
}

function hideProgress(): void {
	status?.hide();
}

function setView(phase: DownloadPhase, detail: string): void {
	view.phase = phase;
	view.detail = detail;
	if (phase !== 'downloading' && phase !== 'checking') {
		view.speed = 0;
	}
}

function showStatus(focus: boolean): void {
	paint(true);
	channel?.show(!focus);
}

function paint(force: boolean): void {
	const now = Date.now();
	if (!force && now - lastPaint < 200) {
		return;
	}
	lastPaint = now;
	const pct = view.total > 0 ? Math.min(100, Math.round((view.received / view.total) * 100)) : 0;
	if (status && (view.phase === 'downloading' || view.phase === 'checking')) {
		const speed = view.phase === 'downloading' ? ` · ${formatDownloadSpeed(view.speed)}` : '';
		status.text = view.phase === 'checking'
			? '$(sync~spin) Embedding model checking'
			: `$(cloud-download) Embedding model ${pct}%${speed}`;
		status.tooltip = `${statusText()}\nClick to open the download status.`;
		status.show();
	}
	if (!channel) {
		return;
	}
	channel.clear();
	channel.appendLine(statusText());
}

function statusText(): string {
	const pct = view.total > 0 ? Math.min(100, Math.round((view.received / view.total) * 100)) : 0;
	const lines = [
		`Status: ${phaseLabel(view.phase)}`,
		view.detail,
	];
	if (view.phase === 'downloading' || view.phase === 'checking' || view.received > 0) {
		lines.push(`Progress: ${pct}% (${formatByteSize(view.received)} of ${formatByteSize(view.total)})`);
	}
	if (view.phase === 'downloading') {
		lines.push(`Speed: ${formatDownloadSpeed(view.speed)}`);
	}
	if (view.file) {
		lines.push(`File: ${view.file}`);
	}
	lines.push('Open this view again with Teenva AI: Embedding Model Status.');
	if (view.phase === 'downloading' || view.phase === 'checking') {
		lines.push('Cancel with Teenva AI: Cancel Embedding Model Download.');
	}
	return lines.filter(Boolean).join('\n');
}

function phaseLabel(phase: DownloadPhase): string {
	switch (phase) {
		case 'downloading': return 'Downloading';
		case 'checking': return 'Checking files';
		case 'installed': return 'Installed';
		case 'failed': return 'Failed';
		case 'cancelled': return 'Cancelled';
		case 'off': return 'Off';
		case 'unsupported': return 'Unsupported';
		default: return 'Idle';
	}
}

function serverBase(): string {
	return 'https://ai-api.teenvaai.in';
}
