/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { InlineCompletionContext, InlineCompletionItemProviderMetadata, TextDocument, TextDocumentChangeEvent } from 'vscode';

const editor = vi.hoisted(() => ({
	providers: [] as { provider: unknown; metadata: unknown }[],
	documents: [] as unknown[],
	visible: [] as unknown[],
	changeListeners: new Set<(e: any) => void>(),
	popups: 0,
}));

vi.mock('vscode', async importOriginal => {
	const none = () => ({ dispose() { } });
	const popup = async () => { editor.popups++; };
	return {
		...await importOriginal<typeof import('vscode')>(),
		ChatHookType: undefined, ChatRequest: undefined, LanguageModelToolInformation: undefined, Extension: undefined, ChatMcpToolInvocationData: undefined,
		ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
		InlineCompletionTriggerKind: { Invoke: 0, Automatic: 1 },
		InlineCompletionEndOfLifeReasonKind: { Accepted: 0, Rejected: 1, Ignored: 2 },
		InlineCompletionsDisposeReasonKind: {},
		InlineCompletionDisplayLocationKind: { Code: 1, Label: 2 },
		InlineCompletionList: class { constructor(readonly items: unknown[]) { } },
		l10n: { t: (text: string) => text },
		env: { isMeteredConnection: false },
		commands: { registerCommand: none, executeCommand: async () => undefined },
		languages: {
			registerInlineCompletionItemProvider: (_selector: unknown, provider: unknown, metadata: unknown) => {
				const entry = { provider, metadata };
				editor.providers.push(entry);
				return { dispose: () => editor.providers.splice(editor.providers.indexOf(entry), 1) };
			},
			onDidChangeDiagnostics: none,
			getDiagnostics: () => [],
		},
		window: {
			get visibleTextEditors() { return editor.visible; },
			onDidChangeTextEditorSelection: none, onDidChangeTextEditorVisibleRanges: none, onDidChangeActiveTextEditor: none,
			showWarningMessage: popup, showErrorMessage: popup, showInformationMessage: popup,
		},
		workspace: {
			get textDocuments() { return editor.documents; },
			notebookDocuments: [],
			getWorkspaceFolder: () => undefined,
			onDidChangeTextDocument: (listener: (e: any) => void) => {
				editor.changeListeners.add(listener);
				return { dispose: () => editor.changeListeners.delete(listener) };
			},
			onDidOpenTextDocument: none, onDidCloseTextDocument: none,
			onDidOpenNotebookDocument: none, onDidCloseNotebookDocument: none, onDidChangeNotebookDocument: none,
		},
	};
});

import { IAuthenticationService } from '../../../../platform/authentication/common/authentication';
import { ConfigKey, IConfigurationService } from '../../../../platform/configuration/common/configurationService';
import { IVSCodeExtensionContext } from '../../../../platform/extContext/common/extensionContext';
import { FetchOptions, IFetcherService, isAbortError, Response as FetcherResponse } from '../../../../platform/networking/common/fetcherService';
import { ITeenvaSuggestionModel, ITeenvaSuggestionModelService } from '../../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { mock } from '../../../../util/common/test/simpleMock';
import { createTextDocumentData, IExtHostDocumentData } from '../../../../util/common/test/shims/textDocument';
import { CancellationTokenSource } from '../../../../util/vs/base/common/cancellation';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { Position, Range, Selection } from '../../../../vscodeTypes';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import type { InlineCompletionProviderImpl } from '../../vscode-node/inlineCompletionProvider';
import { InlineEditProviderFeatureContribution } from '../../vscode-node/inlineEditProviderFeature';

const MODEL: ITeenvaSuggestionModel = { modelId: 'teenva-ai', apiKey: 'test-key', chatUrl: 'https://teenva.test/api/chat/completions', completionsBaseUrl: 'https://teenva.test' };
const BEFORE = 'interface User {\n\tmail: string;\n}\n\nfunction show(user: User) {\n\treturn user.mail;\n}\n';
const ANSWER = BEFORE.replaceAll('mail', 'email');

class FakeModelService implements ITeenvaSuggestionModelService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = new Emitter<void>();
	readonly onDidChangeModel = this.changed.event;
	model: ITeenvaSuggestionModel | undefined;
	readonly accepted: string[] = [];

	set(model: ITeenvaSuggestionModel | undefined) {
		this.model = model;
		this.changed.fire();
	}
	async refresh() { return this.model; }
	async mayRead() { return true; }
	didAccept(file: { fsPath: string }) { this.accepted.push(file.fsPath); }
}

/** Answers every request and keeps a list of the addresses. */
class FakeFetcherService extends mock<IFetcherService>() {
	readonly urls: string[] = [];
	status = 200;
	override async fetch(url: string, _options: FetchOptions) {
		this.urls.push(url);
		const body = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ANSWER }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
		return FetcherResponse.fromText(this.status, '', { get: () => null, *[Symbol.iterator]() { } }, body, 'node-fetch');
	}
	override makeAbortController() { return new AbortController(); }
	override isAbortError(error: unknown) { return isAbortError(error); }
}

/** Fails when anything asks for a token. */
const noSignIn = new class extends mock<IAuthenticationService>() {
	override readonly copilotToken = undefined;
	override readonly onDidCopilotTokenChange = Event.None;
	override readonly onDidAuthenticationChange = Event.None;
	override getCopilotToken(): never { throw new Error('no sign-in expected'); }
};

describe('next edit suggestions feature', () => {
	const disposables = new DisposableStore();
	let models: FakeModelService;
	let fetcher: FakeFetcherService;
	let config: IConfigurationService;
	let data: IExtHostDocumentData;
	let document: TextDocument;

	beforeEach(async () => {
		models = new FakeModelService();
		fetcher = new FakeFetcherService();
		data = createTextDocumentData(URI.file('/src/user.ts'), BEFORE, 'typescript');
		document = data.document;
		editor.documents = [document];
		editor.visible = [{ document, selections: [new Selection(1, 1, 1, 1)], visibleRanges: [new Range(0, 0, 7, 0)] }];

		const services = createExtensionUnitTestingServices(disposables);
		services.define(ITeenvaSuggestionModelService, models);
		services.define(IFetcherService, fetcher);
		services.define(IAuthenticationService, noSignIn);
		services.define(IVSCodeExtensionContext, new class extends mock<IVSCodeExtensionContext>() {
			override readonly globalStorageUri = URI.file('/does-not-exist');
		});
		const accessor = disposables.add(services.createTestingAccessor());
		config = accessor.get(IConfigurationService);
		await config.setConfig(ConfigKey.TeamInternal.InlineEditsDebounce, 20);
		disposables.add(accessor.get(IInstantiationService).createInstance(InlineEditProviderFeatureContribution));
	});

	afterEach(() => {
		disposables.clear();
		expect(editor.providers).toHaveLength(0);
		expect(editor.popups).toBe(0);
	});

	const provider = () => editor.providers[0].provider as InlineCompletionProviderImpl;

	/** Turns the feature on and waits until it follows the open document. */
	async function start() {
		models.set(MODEL);
		await new Promise(resolve => setTimeout(resolve, 50));
	}

	/** Types `text` in front of `mail`, as the user does. */
	function type(text: string) {
		const change = { range: new Range(1, 1, 1, 1), rangeOffset: document.getText().indexOf('\t') + 1, rangeLength: 0, text };
		data.onEvents({
			changes: [{ range: { startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 2 }, rangeOffset: change.rangeOffset, rangeLength: 0, text }],
			versionId: document.version + 1, eol: '\n', isUndoing: false, isRedoing: false,
		});
		editor.changeListeners.forEach(listener => listener({ document, contentChanges: [change], reason: undefined } as unknown as TextDocumentChangeEvent));
	}

	async function ask(token = new CancellationTokenSource().token) {
		const context = { triggerKind: 1, selectedCompletionInfo: undefined, requestUuid: 'request-1', requestIssuedDateTime: Date.now(), earliestShownDateTime: Date.now() } as unknown as InlineCompletionContext;
		return provider().provideInlineCompletionItems(document, new Position(1, 2), context, token);
	}

	test('is on while there is a model, without any sign-in', () => {
		expect(editor.providers).toHaveLength(0);
		models.set(MODEL);
		expect(editor.providers).toHaveLength(1);
		models.set({ ...MODEL, apiKey: 'new-key' });
		expect(editor.providers).toHaveLength(1);
		models.set(undefined);
		expect(editor.providers).toHaveLength(0);
	});

	test('yields to the grey text', () => {
		models.set(MODEL);
		const metadata = editor.providers[0].metadata as InlineCompletionItemProviderMetadata;
		expect(metadata.groupId).toBe('nes');
		expect(metadata.yieldTo).toEqual(['completions']);
		expect(metadata.excludes ?? []).toEqual([]);
	});

	test('suggests the matching change, only asks our server, and reports the accept', async () => {
		await start();
		type('e');
		const list = await ask();
		expect(list?.items).toHaveLength(1);
		const item = list!.items[0] as Parameters<InlineCompletionProviderImpl['handleEndOfLifetime']>[0];
		expect(item.insertText).toContain('email');
		expect(fetcher.urls).toEqual([MODEL.chatUrl]);

		provider().handleEndOfLifetime(item, { kind: 0 });
		expect(models.accepted).toEqual([document.uri.fsPath]);
	});

	test('nothing is asked before the first edit', async () => {
		await start();
		expect((await ask())?.items ?? []).toHaveLength(0);
		expect(fetcher.urls).toEqual([]);
	});

	test('fast typing leads to one request', async () => {
		await start();
		const asked = [];
		for (const letter of ['l', 'i', 'a', 'm']) {
			const cts = new CancellationTokenSource();
			type(letter);
			asked.push(ask(cts.token));
			await new Promise(resolve => setTimeout(resolve, 2));
			cts.cancel();
		}
		type('e');
		await Promise.all([...asked, ask()]);
		expect(fetcher.urls).toHaveLength(1);
	});

	test('the setting turns it off', async () => {
		await start();
		await config.setConfig(ConfigKey.InlineEditsEnabled, false);
		type('e');
		expect(await ask()).toBeUndefined();
		expect(fetcher.urls).toEqual([]);
	});

	test('a server error gives no suggestion and no popup', async () => {
		await start();
		fetcher.status = 500;
		type('e');
		expect((await ask())?.items ?? []).toHaveLength(0);
	});
});
