/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { consultHook, recentEditSummary, requestTabCompletion, type TabEdit } from '../../../../../teenva-agent/src/index.ts';
import { TEENVA_USE_COPILOT_LOOP, useCopilotAgentLoop } from './copilotLoopSetting';
import { createWorkspaceHook } from './workspaceHooks';

const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';
/** Vendor id of the custom-endpoint provider group. The model id comes from that group's configuration. */
const CUSTOM_ENDPOINT_VENDOR = 'customendpoint';
const TAB_TIMEOUT_MS = 450;
const paths = new WeakMap<vscode.InlineCompletionItem, string>();
const edits: TabEdit[] = [];
let registered = false;
/** Model id last passed to `setCurrentModelId` by the inline-completion API. */
let selectedTabModelId: string | undefined;
let tabModelInfo: TabModelInfo | undefined;
const modelInfoListeners = new Set<() => void>();
const onDidChangeModelInfo: vscode.Event<void> = (listener, thisArgs, disposables) => {
	const bound = thisArgs ? listener.bind(thisArgs) : listener;
	modelInfoListeners.add(bound);
	const disposable = new vscode.Disposable(() => {
		modelInfoListeners.delete(bound);
	});
	disposables?.push(disposable);
	return disposable;
};

function fireModelInfo(): void {
	for (const listener of [...modelInfoListeners]) {
		listener();
	}
}

interface TabModelInfo {
	readonly models: ReadonlyArray<{ readonly id: string; readonly name: string }>;
	readonly currentModelId: string;
}

interface ResolvedTeenvaModel {
	url: string;
	modelId: string;
	apiKey?: string;
}

/**
 * Ghost text for the open editor. One short completion request, not an agent turn.
 * `beforeTabFileRead` runs before the prefix is sent. `afterTabFileEdit` runs when the suggestion is accepted.
 */
export function registerTeenvaTab(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.workspace.onDidChangeTextDocument(event => {
		if (event.document.uri.scheme !== 'file') {
			return;
		}
		const now = Date.now();
		for (const change of event.contentChanges) {
			if (!change.text) {
				continue;
			}
			edits.push({ at: now, path: event.document.uri.fsPath, text: change.text.slice(0, 200) });
		}
		const cutoff = now - 60_000;
		while (edits.length > 0 && edits[0].at < cutoff) {
			edits.shift();
		}
	});
	vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, {
		async provideInlineCompletionItems(document, position, _context, token) {
			if (token.isCancellationRequested || document.uri.scheme !== 'file') {
				return [];
			}
			const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
			const hook = root ? await createWorkspaceHook(root) : undefined;
			const read = await consultHook(hook, { event: 'beforeTabFileRead', path: document.uri.fsPath, tool: 'tab' }, false);
			if (!read.proceed) {
				return [];
			}
			const resolved = useCopilotAgentLoop()
				? await resolveSelectedCompletionModel()
				: await resolveModel();
			if (!resolved) {
				return [];
			}
			const offset = document.offsetAt(position);
			const text = document.getText();
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), TAB_TIMEOUT_MS);
			const subscription = token.onCancellationRequested(() => controller.abort());
			try {
				const suggestion = await requestTabCompletion({
					url: resolved.url,
					modelId: resolved.modelId,
					apiKey: resolved.apiKey,
					prefix: text.slice(0, offset),
					suffix: text.slice(offset),
					recentEdits: recentEditSummary(edits, Date.now()),
					signal: controller.signal,
				});
				if (!suggestion) {
					return [];
				}
				const item = new vscode.InlineCompletionItem(suggestion);
				paths.set(item, document.uri.fsPath);
				return [item];
			} finally {
				clearTimeout(timer);
				subscription.dispose();
			}
		},
		handleEndOfLifetime(item, reason) {
			if (reason.kind !== vscode.InlineCompletionEndOfLifeReasonKind.Accepted) {
				return;
			}
			const filePath = paths.get(item);
			const folder = filePath ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath)) : undefined;
			if (!filePath || !folder) {
				return;
			}
			void createWorkspaceHook(folder.uri.fsPath).then(hook => consultHook(hook, {
				event: 'afterTabFileEdit',
				path: filePath,
				tool: 'tab',
			}, false));
		},
		setCurrentModelId(modelId: string): Thenable<void> {
			const trimmed = modelId.trim();
			selectedTabModelId = trimmed.length > 0 ? trimmed : undefined;
			if (tabModelInfo && selectedTabModelId) {
				tabModelInfo = { models: tabModelInfo.models, currentModelId: selectedTabModelId };
				fireModelInfo();
			}
			return Promise.resolve();
		},
		onDidChangeModelInfo,
		get modelInfo(): TabModelInfo | undefined {
			return useCopilotAgentLoop() ? tabModelInfo : undefined;
		},
	}, { displayName: 'Teenva AI', debounceDelayMs: 150 });
	vscode.workspace.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(TEENVA_USE_COPILOT_LOOP)) {
			void refreshTabModelInfo();
		}
	});
	const languageModels = vscode.lm;
	if (languageModels?.onDidChangeChatModels) {
		languageModels.onDidChangeChatModels(() => {
			void refreshTabModelInfo();
		});
	}
	void refreshTabModelInfo();
}

/** Flag off: same resolve target as before the Copilot loop pointed tab at the selected model. */
async function resolveModel(): Promise<ResolvedTeenvaModel | undefined> {
	return askRuntimeModel('teenva-ai');
}

/**
 * Flag on: the inline-completion API's selected model, otherwise the configured
 * custom-endpoint model. URL and API key come back from that configuration.
 */
async function resolveSelectedCompletionModel(): Promise<ResolvedTeenvaModel | undefined> {
	const requested = selectedTabModelId || await configuredCustomEndpointModelId();
	if (!requested) {
		return undefined;
	}
	return askRuntimeModel(requested);
}

async function configuredCustomEndpointModelId(): Promise<string | undefined> {
	try {
		const models = await vscode.lm.selectChatModels({ vendor: CUSTOM_ENDPOINT_VENDOR });
		for (const model of models) {
			if (model.id) {
				return model.id;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

async function refreshTabModelInfo(): Promise<void> {
	if (!useCopilotAgentLoop()) {
		if (tabModelInfo) {
			tabModelInfo = undefined;
			fireModelInfo();
		}
		return;
	}
	let models: Array<{ id: string; name: string }> = [];
	try {
		const listed = await vscode.lm.selectChatModels({ vendor: CUSTOM_ENDPOINT_VENDOR });
		models = listed.filter(model => model.id.length > 0).map(model => ({ id: model.id, name: model.name || model.id }));
	} catch {
		models = [];
	}
	if (models.length === 0) {
		if (tabModelInfo) {
			tabModelInfo = undefined;
			fireModelInfo();
		}
		return;
	}
	const current = selectedTabModelId && models.some(model => model.id === selectedTabModelId)
		? selectedTabModelId
		: models[0].id;
	tabModelInfo = { models, currentModelId: current };
	fireModelInfo();
}

async function askRuntimeModel(modelId: string): Promise<ResolvedTeenvaModel | undefined> {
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
		apiKey: typeof record.apiKey === 'string' ? record.apiKey : undefined,
	};
}

registerTeenvaTab();
