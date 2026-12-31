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
	installDownloadActive,
	installFromFolder,
	installModel,
	localModelReady,
	modelInstalled,
	platformSupported,
	readInstallProgress,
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
	/** True when this window is reading progress from a download another window owns. */
	following: boolean;
}

let status: vscode.StatusBarItem | undefined;
let channel: vscode.OutputChannel | undefined;
let abort: AbortController | undefined;
let follow: AbortController | undefined;
let installing = false;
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
	following: false,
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
		vscode.commands.registerCommand('teenva.ai.embeddingModelStatus', () => showStatus()),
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
	if (installing && !manual) {
		return;
	}
	stopFollowing();
	abort?.abort();
	const token = new AbortController();
	abort = token;
	installing = true;
	let failures = 0;
	try {
		while (!token.signal.aborted) {
			rate.reset();
			view.received = 0;
			view.total = 0;
			view.file = '';
			view.speed = 0;
			view.following = false;
			setView('downloading', failures === 0 ? 'Downloading the embedding model from the Teenva server.' : 'The embedding model download failed. Starting again.');
			showProgress();
			paint(true);
			const result = await installModel({
				enabled: true,
				serverBase: serverBase(),
				signal: token.signal,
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
			if (token.signal.aborted || result.reason === 'cancelled') {
				if (abort === token) {
					hideProgress();
					setView('cancelled', 'The download was cancelled.');
					paint(true);
				}
				return;
			}
			if (result.ok) {
				await markInstalled(manual);
				return;
			}
			if (result.reason === 'busy') {
				const followed = await followOtherDownload(manual, token);
				if (token.signal.aborted || followed === 'aborted') {
					if (abort === token) {
						hideProgress();
						setView('cancelled', 'The download was cancelled.');
						paint(true);
					}
					return;
				}
				if (followed === 'installed') {
					return;
				}
				failures = 0;
				continue;
			}
			if (result.reason === 'off') {
				hideProgress();
				setView('off', 'Local embeddings are turned off.');
				paint(true);
				return;
			}
			failures++;
			setView('downloading', `The embedding model was not installed (${result.reason ?? 'download'}). Starting again.`);
			paint(true);
			if (failures > 1) {
				await delay(Math.min(15_000, 1_000 * 2 ** (failures - 2)));
			}
		}
		if (abort === token) {
			hideProgress();
			setView('cancelled', 'The download was cancelled.');
			paint(true);
		}
	} finally {
		if (abort === token) {
			installing = false;
		}
	}
}

async function cancelDownload(): Promise<void> {
	if (view.following) {
		void vscode.window.showInformationMessage('The embedding model is downloading in another window. Cancel it from that window.');
		return;
	}
	abort?.abort();
	hideProgress();
}

async function skipDownload(): Promise<void> {
	abort?.abort();
	stopFollowing();
	hideProgress();
	await vscode.workspace.getConfiguration().update('teenva.agent.localEmbeddings', false, vscode.ConfigurationTarget.Global);
	setView('off', 'Local embeddings are turned off.');
	paint(true);
}

async function removeNow(): Promise<void> {
	abort?.abort();
	stopFollowing();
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
		view.following = false;
	}
}

function showStatus(): void {
	void revealStatus();
}

async function revealStatus(): Promise<void> {
	await refreshReady();
	if (!ready && teenvaLocalEmbeddings() && platformSupported() && !installing) {
		void installNow(false);
	} else if (!view.following && view.phase !== 'downloading' && view.phase !== 'checking' && await installDownloadActive()) {
		void installNow(false);
	}
	paint(true);
	channel?.show(true);
}

async function markInstalled(manual: boolean): Promise<void> {
	ready = true;
	view.following = false;
	setView('installed', 'The embedding model is installed.');
	hideProgress();
	paint(true);
	for (const listener of readyListeners) {
		listener();
	}
	if (manual) {
		void vscode.window.showInformationMessage('The embedding model is installed.');
	}
}

async function followOtherDownload(manual: boolean, owner: AbortController): Promise<'installed' | 'stopped' | 'aborted'> {
	stopFollowing();
	const token = new AbortController();
	follow = token;
	rate.reset();
	view.following = true;
	view.received = 0;
	view.total = 0;
	view.file = '';
	view.speed = 0;
	setView('downloading', 'Downloading the embedding model. Another window is doing the download.');
	showProgress();
	paint(true);
	while (!token.signal.aborted && !owner.signal.aborted) {
		const progress = await readInstallProgress();
		if (token.signal.aborted || owner.signal.aborted) {
			return 'aborted';
		}
		if (progress) {
			view.following = true;
			view.received = progress.received;
			view.total = progress.total;
			view.file = progress.file;
			view.speed = rate.update(progress.received);
			view.phase = progress.phase;
			view.detail = progress.phase === 'checking'
				? 'Checking the downloaded files. Another window is doing the download.'
				: 'Downloading the embedding model. Another window is doing the download.';
			paint(false);
		}
		const active = await installDownloadActive();
		if (token.signal.aborted || owner.signal.aborted) {
			return 'aborted';
		}
		if (!active) {
			await refreshReady();
			if (ready) {
				await markInstalled(manual);
				return 'installed';
			}
			setView('downloading', 'The embedding model download stopped. Starting again.');
			paint(true);
			return 'stopped';
		}
		await delay(300);
	}
	return 'aborted';
}

function stopFollowing(): void {
	follow?.abort();
	follow = undefined;
	view.following = false;
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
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
	if ((view.phase === 'downloading' || view.phase === 'checking') && !view.following) {
		lines.push('Cancel with Teenva AI: Cancel Embedding Model Download.');
		lines.push('If the download fails, it starts again immediately.');
	}
	if (view.following) {
		lines.push('This window is only showing the download. Cancel it from the window that started it.');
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
