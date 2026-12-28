/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createServer, IncomingHttpHeaders, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { InlineCompletionContext, InlineCompletionItemProvider, TextDocument } from 'vscode';

const editor = vi.hoisted(() => ({
	providers: [] as unknown[],
	commands: new Map<string, (...args: unknown[]) => unknown>(),
	context: new Map<string, unknown>(),
	settings: new Map<string, unknown>(),
	status: { text: '', detail: '', severity: 0, selector: '*' as unknown, dispose() { } },
	popups: 0,
}));

vi.mock('vscode', async importOriginal => {
	const none = () => ({ dispose() { } });
	const popup = async () => { editor.popups++; };
	return {
		...await importOriginal<typeof import('vscode')>(),
		ChatHookType: undefined, ChatRequest: undefined, LanguageModelToolInformation: undefined, Extension: undefined, ChatMcpToolInvocationData: undefined,
		Disposable: class {
			static from(...items: { dispose(): void }[]) { return { dispose: () => items.forEach(item => item.dispose()) }; }
			constructor(readonly dispose: () => void) { }
		},
		ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
		InlineCompletionTriggerKind: { Invoke: 0, Automatic: 1 },
		InlineCompletionEndOfLifeReasonKind: { Accepted: 0, Rejected: 1, Ignored: 2 },
		InlineCompletionsDisposeReasonKind: {},
		LanguageStatusSeverity: { Information: 0, Warning: 1, Error: 2 },
		ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
		QuickPickItemKind: { Separator: -1, Default: 0 },
		version: '1.0.0',
		env: { uriScheme: 'teenva', appName: 'Teenva Coder', appRoot: '/', isMeteredConnection: false },
		commands: {
			registerCommand: (id: string, run: (...args: unknown[]) => unknown) => {
				editor.commands.set(id, run);
				return { dispose: () => editor.commands.delete(id) };
			},
			executeCommand: async (id: string, key: string, value: unknown) => {
				if (id === 'setContext') { editor.context.set(key, value); }
			},
		},
		languages: {
			registerInlineCompletionItemProvider: (_selector: unknown, provider: unknown) => {
				editor.providers.push(provider);
				return { dispose: () => editor.providers.splice(editor.providers.indexOf(provider), 1) };
			},
			createLanguageStatusItem: () => editor.status,
			onDidChangeDiagnostics: none,
			getDiagnostics: () => [],
			match: () => 0,
		},
		window: {
			visibleTextEditors: [],
			tabGroups: { all: [], onDidChangeTabs: none },
			onDidChangeActiveTextEditor: none,
			onDidChangeVisibleTextEditors: none,
			onDidChangeTextEditorSelection: none,
			onDidChangeTextEditorVisibleRanges: none,
			createOutputChannel: () => ({ appendLine() { }, show() { }, dispose() { } }),
			showWarningMessage: popup, showErrorMessage: popup, showInformationMessage: popup,
		},
		workspace: {
			textDocuments: [], notebookDocuments: [], workspaceFolders: [],
			getWorkspaceFolder: () => undefined,
			getConfiguration: (section?: string) => ({
				...Object.fromEntries([...editor.settings].filter(([key]) => key.startsWith(`${section}.`)).map(([key, value]) => [key.slice(section!.length + 1), value])),
				get: (key: string, fallback?: unknown) => editor.settings.get(section ? `${section}.${key}` : key) ?? fallback,
				inspect: () => undefined,
				update: async (key: string, value: unknown) => { editor.settings.set(section ? `${section}.${key}` : key, value); },
			}),
			onDidChangeConfiguration: none, onDidOpenTextDocument: none, onDidCloseTextDocument: none, onDidChangeTextDocument: none,
			onDidChangeWorkspaceFolders: none, onDidOpenNotebookDocument: none, onDidCloseNotebookDocument: none, onDidChangeNotebookDocument: none,
			fs: {},
		},
	};
});

import { IAuthenticationService } from '../../../../platform/authentication/common/authentication';
import { ILanguageContextProviderService } from '../../../../platform/languageContextProvider/common/languageContextProviderService';
import { NullLanguageContextProviderService } from '../../../../platform/languageContextProvider/common/nullLanguageContextProviderService';
import { ILanguageDiagnosticsService } from '../../../../platform/languages/common/languageDiagnosticsService';
import { TestLanguageDiagnosticsService } from '../../../../platform/languages/common/testLanguageDiagnosticsService';
import { ICompletionsFetchService } from '../../../../platform/nesFetch/common/completionsFetchService';
import { CompletionsFetchService } from '../../../../platform/nesFetch/node/completionsFetchServiceImpl';
import { FetchOptions, IFetcherService, isAbortError, Response as FetcherResponse } from '../../../../platform/networking/common/fetcherService';
import { ITeenvaSuggestionModel, ITeenvaSuggestionModelService } from '../../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { createPlatformServices } from '../../../../platform/test/node/services';
import { mock } from '../../../../util/common/test/simpleMock';
import { CancellationTokenSource } from '../../../../util/vs/base/common/cancellation';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { URI } from '../../../../util/vs/base/common/uri';
import { SyncDescriptor } from '../../../../util/vs/platform/instantiation/common/descriptors';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { Position } from '../../../../vscodeTypes';
import { CompletionsCoreContribution } from '../completionsCoreContribution';
import { CopilotInlineCompletionItemProviderService } from '../copilotInlineCompletionItemProviderService';

const KEY = 'test-key';
const ACTIVATED = 'teenva.agent.extensionUnification.activated';

class FakeModelService implements ITeenvaSuggestionModelService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = new Emitter<void>();
	readonly onDidChangeModel = this.changed.event;
	model: ITeenvaSuggestionModel | undefined;
	readable = true;
	readonly accepted: string[] = [];

	set(model: ITeenvaSuggestionModel | undefined) {
		this.model = model;
		this.changed.fire();
	}
	async refresh() { return this.model; }
	async mayRead() { return this.readable; }
	didAccept(file: { fsPath: string }) { this.accepted.push(file.fsPath); }
}

/** Real requests, and a list of every address that was asked for. */
class RecordingFetcherService extends mock<IFetcherService>() {
	readonly urls: string[] = [];
	override async fetch(url: string, options: FetchOptions) {
		this.urls.push(url);
		const { method, headers, body, signal } = options;
		const response = await fetch(url, { method, headers, body, signal: signal as AbortSignal });
		return new FetcherResponse(response.status, response.statusText, response.headers, response.body, 'node-fetch', () => { }, '', '');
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

type Request = { url: string; headers: IncomingHttpHeaders; body: Record<string, any>; closed: Promise<void> };

function answer(response: ServerResponse, text: string) {
	response.writeHead(200, { 'content-type': 'text/event-stream' });
	response.write(`data: ${JSON.stringify({ choices: [{ index: 0, text, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ index: 0, text: '', finish_reason: 'stop' }] })}\n\n`);
	response.end('data: [DONE]\n\n');
}

function textDocument(text: string, languageId = 'javascript'): TextDocument {
	const lines = text.split('\n');
	return {
		uri: URI.file('/project/main.js'), languageId, version: 1, lineCount: lines.length,
		getText: () => text,
		lineAt: (line: number) => ({ text: lines[line] }),
	} as unknown as TextDocument;
}

describe('grey text with teenva-ai', () => {
	let store: DisposableStore;
	let server: Server;
	let requests: Request[];
	let respond: (response: ServerResponse) => void;
	let models: FakeModelService;
	let fetcher: RecordingFetcherService;
	let model: ITeenvaSuggestionModel;

	beforeEach(async () => {
		editor.providers.length = 0;
		editor.popups = 0;
		editor.settings.clear();
		requests = [];
		respond = response => answer(response, '\tconsole.log(1);');
		server = createServer((request, response) => {
			let body = '';
			request.on('data', chunk => body += chunk);
			request.on('end', () => {
				const closed = new Promise<void>(resolve => response.on('close', () => { if (!response.writableFinished) { resolve(); } }));
				requests.push({ url: request.url!, headers: request.headers, body: JSON.parse(body), closed });
				respond(response);
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		model = { modelId: 'teenva-ai', apiKey: KEY, chatUrl: `${origin}/api/chat/completions`, completionsBaseUrl: `${origin}/api/v1/code-suggestions` };

		store = new DisposableStore();
		models = new FakeModelService();
		fetcher = new RecordingFetcherService();
		const services = store.add(createPlatformServices(store));
		services.define(ITeenvaSuggestionModelService, models);
		services.define(IFetcherService, fetcher);
		services.define(ICompletionsFetchService, new SyncDescriptor(CompletionsFetchService));
		services.define(IAuthenticationService, noSignIn);
		services.define(ILanguageContextProviderService, new NullLanguageContextProviderService());
		services.define(ILanguageDiagnosticsService, new TestLanguageDiagnosticsService());
		const instantiation = services.createTestingAccessor().get(IInstantiationService);
		const providers = store.add(instantiation.createInstance(CopilotInlineCompletionItemProviderService));
		store.add(new CompletionsCoreContribution(providers, models));
	});

	afterEach(async () => {
		store.dispose();
		server.closeAllConnections();
		await new Promise(resolve => server.close(resolve));
	});

	function ask(text = 'function main() {\n\t\n}\n', position = new Position(1, 1), automatic = true, source = new CancellationTokenSource()) {
		const provider = editor.providers[0] as InlineCompletionItemProvider;
		const context = { triggerKind: automatic ? 1 : 0, requestUuid: 'id', selectedCompletionInfo: undefined } as unknown as InlineCompletionContext;
		return Promise.resolve(provider.provideInlineCompletionItems(textDocument(text), position, context, source.token)).then(list => (list as { items: any[] } | undefined)?.items ?? []);
	}

	test('follows the model, without a sign-in', () => {
		expect(editor.providers).toHaveLength(0);
		expect(editor.context.get(ACTIVATED)).toBe(false);

		models.set(model);
		expect(editor.providers).toHaveLength(1);
		expect(editor.context.get(ACTIVATED)).toBe(true);
		expect(editor.context.get('teenva.agent.activated')).toBe(true);
		expect(editor.commands.has('teenva.agent.chat.completions.toggle')).toBe(true);

		models.set({ ...model, apiKey: 'other' });
		expect(editor.providers).toHaveLength(1);

		models.set(undefined);
		expect(editor.providers).toHaveLength(0);
		expect(editor.context.get(ACTIVATED)).toBe(false);
		expect(editor.commands.has('teenva.agent.chat.completions.toggle')).toBe(false);

		models.set(model);
		expect(editor.providers).toHaveLength(1);
	});

	test('asks only our server, with our key and one choice', async () => {
		models.set(model);
		const items = await ask();
		expect(items.map(item => item.insertText)).toEqual(['\tconsole.log(1);']);

		expect(fetcher.urls).toEqual([`${model.completionsBaseUrl}/v1/engines/teenva-ai/completions`]);
		const { headers, body } = requests[0];
		expect(headers.authorization).toBe(`Bearer ${KEY}`);
		expect(JSON.stringify(headers)).not.toMatch(/copilot|github|machineid|sessionid|organization/i);
		expect(body).toMatchObject({ n: 1, stream: true, temperature: 0, extra: { language: 'javascript' } });
		expect(body.prompt).toContain('function main() {');
		expect(body.suffix).toContain('}');
		expect(body.max_tokens).toBeLessThanOrEqual(256);
		expect(body).not.toHaveProperty('nwo');
		expect(body).not.toHaveProperty('code_annotations');
	});

	test('keeps a long prompt within the limits', async () => {
		models.set(model);
		const code = 'const value = compute(1, 2, 3);\n'.repeat(3000);
		await ask(`${code}\n${code}`, new Position(3000, 0));
		expect(requests).toHaveLength(1);
		expect(requests[0].body.extra.prompt_tokens).toBeGreaterThan(1500);
		expect(requests[0].body.extra.prompt_tokens).toBeLessThanOrEqual(2000);
		expect(requests[0].body.extra.suffix_tokens).toBeLessThanOrEqual(400);
	});

	test('answers from the cache, also when asked for more choices, and sends nothing ahead', async () => {
		models.set(model);
		const [item] = await ask();
		(editor.providers[0] as any).handleDidShowCompletionItem(item);
		await ask(undefined, undefined, false);
		await ask('function main() {\n\tcon\n}\n', new Position(1, 4));
		expect(requests).toHaveLength(1);
	});

	test('typing on closes the connection', async () => {
		models.set(model);
		respond = response => { response.writeHead(200); response.write(': wait\n\n'); };
		const source = new CancellationTokenSource();
		const result = ask(undefined, undefined, true, source);
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		source.cancel();
		await requests[0].closed;
		expect(await result).toEqual([]);
		expect(editor.status.severity).toBe(0);

		respond = response => answer(response, 'ok();');
		expect(await ask()).toHaveLength(1); // a cancelled request is no failure
	});

	test('typing on within the debounce sends nothing', async () => {
		models.set(model);
		const source = new CancellationTokenSource();
		const result = ask(undefined, undefined, true, source);
		setTimeout(() => source.cancel(), 20);
		await result;
		expect(requests).toHaveLength(0);
	});

	test.each([401, 403, 404])('stops after %i until the model changes', async status => {
		models.set(model);
		respond = response => { response.writeHead(status); response.end(); };
		expect(await ask()).toEqual([]);
		await ask();
		await ask(undefined, undefined, false);
		expect(requests).toHaveLength(1);
		expect(editor.status.severity).toBe(2);
		expect(editor.status.detail).toMatch(/suggestions/);
		expect(editor.status.detail).not.toMatch(/copilot|github/i);
		expect(editor.popups).toBe(0);

		respond = response => answer(response, 'ok();');
		models.set({ ...model, apiKey: 'new-key' });
		expect(editor.status.severity).toBe(0);
		expect(await ask()).toHaveLength(1);
		expect(requests[1].headers.authorization).toBe('Bearer new-key');
	});

	test.each([429, 500])('pauses for a short time after %i', async status => {
		models.set(model);
		respond = response => { response.writeHead(status); response.end(); };
		await ask();
		await ask();
		expect(requests).toHaveLength(1);
		expect(editor.popups).toBe(0);

		const now = Date.now();
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 3_000);
		try {
			respond = response => answer(response, 'ok();');
			expect(await ask()).toHaveLength(1);
		} finally {
			clock.mockRestore();
		}
	});

	test('sends nothing for a file that may not be read', async () => {
		models.set(model);
		models.readable = false;
		expect(await ask()).toEqual([]);
		expect(fetcher.urls).toEqual([]);
	});

	test('tells when a suggestion is accepted and looks nothing up', async () => {
		models.set(model);
		const [item] = await ask();
		await (editor.providers[0] as any).handleEndOfLifetime(item, { kind: 0 });
		await new Promise(resolve => setTimeout(resolve, 50));
		expect(models.accepted).toEqual([URI.file('/project/main.js').fsPath]);
		expect(fetcher.urls).toHaveLength(1);
	});

	test('keeps the setting per language', async () => {
		editor.settings.set('teenva.agent.enable', { javascript: false });
		models.set(model);
		expect(await ask()).toEqual([]);
		expect(requests).toHaveLength(0);
	});
});
