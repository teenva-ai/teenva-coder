/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ConfigKey, IConfigurationService } from '../../../../platform/configuration/common/configurationService';
import { DocumentId } from '../../../../platform/inlineEdits/common/dataTypes/documentId';
import { Edits, RootedEdit } from '../../../../platform/inlineEdits/common/dataTypes/edit';
import { LanguageId } from '../../../../platform/inlineEdits/common/dataTypes/languageId';
import { InlineEditRequestLogContext } from '../../../../platform/inlineEdits/common/inlineEditLogContext';
import { IInlineEditsModelService } from '../../../../platform/inlineEdits/common/inlineEditsModelService';
import { NoNextEditReason, StatelessNextEditDocument, StatelessNextEditRequest } from '../../../../platform/inlineEdits/common/statelessNextEditProvider';
import { IXtabHistoryEditEntry } from '../../../../platform/inlineEdits/common/workspaceEditTracker/nesXtabHistoryTracker';
import { InlineEditsModelService } from '../../../../platform/inlineEdits/node/inlineEditsModelService';
import { IFetcherService } from '../../../../platform/networking/common/fetcherService';
import { NodeFetcherService } from '../../../../platform/networking/node/test/nodeFetcherService';
import { ITeenvaSuggestionModel, ITeenvaSuggestionModelService } from '../../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { TestLogService } from '../../../../platform/testing/common/testLogService';
import { AsyncIterUtils } from '../../../../util/common/asyncIterableUtils';
import { DeferredPromise } from '../../../../util/vs/base/common/async';
import { CancellationToken, CancellationTokenSource } from '../../../../util/vs/base/common/cancellation';
import { Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { LineEdit } from '../../../../util/vs/editor/common/core/edits/lineEdit';
import { StringEdit, StringReplacement } from '../../../../util/vs/editor/common/core/edits/stringEdit';
import { OffsetRange } from '../../../../util/vs/editor/common/core/ranges/offsetRange';
import { StringText } from '../../../../util/vs/editor/common/core/text/abstractText';
import { SyncDescriptor } from '../../../../util/vs/platform/instantiation/common/descriptors';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { cleanEditWindowLines } from '../../common/teenvaPrompt';
import { XtabProvider } from '../../node/xtabProvider';

/** Server events for an answer: first thinking, then the text in small parts. */
function answer(text: string, finishReason: string | null = 'stop'): string {
	const chunk = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	return chunk({ role: 'assistant', content: '' })
		+ chunk({ reasoning_content: 'const wrong = "this is only thinking";\n' })
		+ (text.match(/[\s\S]{1,7}/g) ?? []).map(content => chunk({ content })).join('')
		+ chunk({}, finishReason)
		+ 'data: [DONE]\n\n';
}

const BEFORE = ['interface User {', '\tmail: string;', '}', '', 'function show(user: User) {', '\treturn user.mail;', '}', ''].join('\n');
const AFTER = BEFORE.replace('\tmail', '\temail');
const ANSWER = AFTER.replace('user.mail', 'user.email');

describe('next edit suggestions with teenva-ai', () => {
	const disposables = new DisposableStore();
	let server: Server;
	let requests: { url: string | undefined; headers: IncomingMessage['headers']; body: any }[];
	let respond: (res: ServerResponse) => void;
	let closed: DeferredPromise<void>;
	let model: ITeenvaSuggestionModel | undefined;
	let unreadable: Set<string>;
	let provider: XtabProvider;

	beforeEach(async () => {
		requests = [];
		closed = new DeferredPromise();
		unreadable = new Set();
		respond = res => res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(answer(ANSWER));
		server = createServer(async (req, res) => {
			res.on('close', () => closed.complete());
			let body = '';
			for await (const chunk of req) { body += chunk; }
			requests.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
			respond(res);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		model = { modelId: 'teenva-ai', apiKey: 'test-key', chatUrl: `${base}/api/chat/completions`, completionsBaseUrl: base };

		const services = createExtensionUnitTestingServices(disposables);
		services.define(IInlineEditsModelService, new SyncDescriptor(InlineEditsModelService));
		services.define(IFetcherService, new SyncDescriptor(NodeFetcherService));
		services.define(ITeenvaSuggestionModelService, {
			_serviceBrand: undefined,
			get model() { return model; },
			onDidChangeModel: Event.None,
			refresh: async () => model,
			mayRead: async file => !unreadable.has(file.fsPath),
			didAccept() { },
		});
		const accessor = disposables.add(services.createTestingAccessor());
		await accessor.get(IConfigurationService).setConfig(ConfigKey.TeamInternal.InlineEditsDebounce, 1);
		provider = accessor.get(IInstantiationService).createInstance(XtabProvider);
	});

	afterEach(() => {
		disposables.clear();
		server.closeAllConnections();
		server.close();
	});

	function historyEdit(path: string, before: string, at: number, text: string): IXtabHistoryEditEntry {
		return { kind: 'edit', docId: DocumentId.create(`file://${path}`), ordinal: 0, edit: new RootedEdit(new StringText(before), StringEdit.single(new StringReplacement(OffsetRange.emptyAt(at), text))) };
	}

	/** The user typed the `e` of `email`. Returns the file after all suggestions are applied. */
	async function suggest(token = CancellationToken.None, otherHistory: IXtabHistoryEditEntry[] = []) {
		const at = BEFORE.indexOf('mail');
		const edit = StringEdit.single(new StringReplacement(OffsetRange.emptyAt(at), 'e'));
		const id = DocumentId.create('file:///src/user.ts');
		const document = new StatelessNextEditDocument(id, undefined, LanguageId.create('typescript'), BEFORE.split('\n'), LineEdit.empty, new StringText(BEFORE), new Edits(StringEdit, [edit]));
		const request = new StatelessNextEditRequest('request', 'opportunity', new StringText(AFTER), [document], 0, [...otherHistory, historyEdit('/src/user.ts', BEFORE, at, 'e')],
			new DeferredPromise<any>(), undefined, false, new InlineEditRequestLogContext(id.uri, 1, undefined), undefined, undefined, Date.now(), []);
		const { yields, reason } = await collect(provider.provideNextEdit(request, new TestLogService(), request.logContext, token));
		const lines = AFTER.split('\n');
		for (const { v } of yields.reverse()) {
			lines.splice(v.edit.lineRange.startLineNumber - 1, v.edit.lineRange.length, ...v.edit.newLines);
		}
		return { text: lines.join('\n'), count: yields.length, reason };
	}

	async function collect(gen: ReturnType<XtabProvider['provideNextEdit']>) {
		const yields = [];
		let next = await gen.next();
		while (!next.done) {
			yields.push(next.value);
			next = await gen.next();
		}
		return { yields, reason: next.value.v };
	}

	test('asks the chat address with our key and metadata, and skips the thinking', async () => {
		expect(await suggest()).toMatchObject({ text: ANSWER, count: 1 });

		expect(requests).toHaveLength(1);
		const { url, headers, body } = requests[0];
		expect(url).toBe('/api/chat/completions');
		expect(headers.authorization).toBe('Bearer test-key');
		expect(JSON.stringify(headers)).not.toMatch(/copilot|github/i);
		const { messages, ...rest } = body;
		expect(rest).toEqual({
			model: 'teenva-ai', stream: true, temperature: 0, max_tokens: 2000,
			metadata: { client: 'teenva-coder', reasoning: 'low', task: 'next_edit' },
		});
		expect(messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
		expect(messages[1].content).toMatchInlineSnapshot(`
			"Recent edits, oldest first:
			<recent_edits>
			--- /src/user.ts
			+++ /src/user.ts
			@@ -1,1 +1,1 @@
			-	mail: string;
			+	email: string;
			</recent_edits>

			Current file /src/user.ts:
			<current_file>
			interface User {
				email: string;
			}

			function show(user: User) {
				return user.mail;
			}

			</current_file>

			Edit window (lines 1-8):
			<edit_window>
			interface User {
				e<|cursor|>mail: string;
			}

			function show(user: User) {
				return user.mail;
			}

			</edit_window>"
		`);
	});

	test.each([
		['a markdown fence', '```typescript\n' + ANSWER.trimEnd() + '\n```'],
		['echoed tags', '<edit_window>\n' + ANSWER + '\n</edit_window>'],
		['a missing final newline', ANSWER.trimEnd()],
		['an echoed cursor', ANSWER.replace('\temail', '\te<|cursor|>mail')],
	])('accepts %s', async (_name, text) => {
		respond = res => res.end(answer(text));
		expect(await suggest()).toMatchObject({ text: ANSWER, count: 1 });
	});

	test.each([
		['the same text', AFTER],
		['the same text in a fence', '```ts\n' + AFTER + '```\n'],
		['an empty answer', ''],
		['a sentence', 'Nothing needs to change.'],
	])('%s gives no suggestion', async (_name, text) => {
		respond = res => res.end(answer(text));
		const { count, reason } = await suggest();
		expect(count).toBe(0);
		expect(reason).toBeInstanceOf(NoNextEditReason.NoSuggestions);
	});

	test('cancelling closes the connection', async () => {
		const cts = new CancellationTokenSource();
		respond = res => {
			res.write(answer('').split('\n\n')[0] + '\n\n');
			setTimeout(() => cts.cancel(), 20);
		};
		expect((await suggest(cts.token)).reason).toBeInstanceOf(NoNextEditReason.GotCancelled);
		await closed.p;
	});

	test.each([401, 403, 404])('HTTP %i stops the requests until the key changes', async status => {
		respond = res => res.writeHead(status).end('{}');
		await suggest();
		await suggest();
		expect(requests).toHaveLength(1);

		model = { ...model!, apiKey: 'new-key' };
		respond = res => res.end(answer(ANSWER));
		expect((await suggest()).text).toBe(ANSWER);
	});

	test.each([
		['HTTP 500', (res: ServerResponse) => res.writeHead(500).end()],
		['a broken stream', (res: ServerResponse) => res.end(answer('', null))],
	])('%s pauses the requests', async (_name, fail) => {
		respond = fail;
		expect((await suggest()).count).toBe(0);
		await suggest();
		expect(requests).toHaveLength(1);
	});

	test('no request without a model', async () => {
		model = undefined;
		expect((await suggest()).count).toBe(0);
		expect(requests).toHaveLength(0);
	});

	test('asks mayRead for the file and for the files in the history', async () => {
		const history = [historyEdit('/src/open.ts', '', 0, 'const open = 1;'), historyEdit('/src/secret.ts', '', 0, 'const secret = 2;')];
		unreadable.add('/src/secret.ts');
		await suggest(CancellationToken.None, history);
		expect(requests[0].body.messages[1].content).toContain('const open = 1;');
		expect(requests[0].body.messages[1].content).not.toContain('secret');

		unreadable.add('/src/user.ts');
		expect((await suggest()).count).toBe(0);
		expect(requests).toHaveLength(1);
	});
});

describe('cleanEditWindowLines', () => {
	const noSuggestions = new NoNextEditReason.NoSuggestions(new StringText(''), undefined);
	const clean = (answer: string, window: string) => AsyncIterUtils.toArray(cleanEditWindowLines(AsyncIterUtils.fromArray(answer.split('\n')), window.split('\n'), noSuggestions)).then(lines => lines.join('\n'));

	test.each([
		['keeps blank lines at both ends', 'a\nb', '\n\na\nc\n\n', '\n\na\nb\n\n'],
		['keeps fences of a markdown file', '# T\n```\nnew\n```', '# T\n```\nold\n```', '# T\n```\nnew\n```'],
		['removes only the outer fence of a markdown file', '```md\n# T\n```\nnew\n```\n```', '# T\n```\nold\n```', '# T\n```\nnew\n```'],
		['drops an explanation after the fence', '```\na\nb\n```\nI changed b.', 'a\nc', 'a\nb'],
		['fills an empty window', 'a\n\nb', '', 'a\n\nb'],
	])('%s', async (_name, answer, window, expected) => {
		expect(await clean(answer, window)).toBe(expected);
	});
});
