/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostByokLmHandler, IByokLmChatRequest, IByokLmModelInfo } from '../../../../../../platform/agentHost/common/agentHostByokLm.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionInfo, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostClientByokLmCapabilityMetaKey, createClientByokLmProvider, IAgentHostClientByokLmService } from '../../../../../../platform/agentHost/common/clientByokLmProtocol.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import type { InitializeResult } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { IDialogService, IPrompt } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService, IPromptChoice, NoOpNotification } from '../../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { AgentHostClientByokLmService, AgentHostClientByokLmStatusContribution } from '../../../browser/agentSessions/agentHost/agentHostClientByokLmService.js';
import { AgentHostModelAccessService } from '../../../browser/agentSessions/agentHost/agentHostModelAccess.js';
import { AgentHostModelSourceStatusService } from '../../../browser/agentSessions/agentHost/agentHostModelSourceStatusService.js';

suite('AgentHostClientByokLmService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const model: IByokLmModelInfo = { vendor: 'custom', id: 'm', modelIdentifier: 'custom/My/m' };
	const request: IByokLmChatRequest = { requestId: 'r1', vendor: 'custom', modelId: 'My/m', input: [] };
	const denied = { output: [], error: 'The model is not allowed for this server' };
	const answered = { output: [{ type: 'message' as const, content: [{ type: 'text' as const, text: 'hello' }] }] };

	function createFixture(storageService: IStorageService = store.add(new InMemoryStorageService())) {
		const questions: { readonly prompt: IPrompt<boolean>; readonly answer: DeferredPromise<boolean> }[] = [];
		const notifications: IPromptChoice[][] = [];
		const requests: IByokLmChatRequest[] = [];
		const listed: (boolean | undefined)[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IStorageService, storageService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IDialogService, {
			prompt: async (prompt: IPrompt<boolean>) => {
				const answer = new DeferredPromise<boolean>();
				questions.push({ prompt, answer });
				return { result: await answer.p };
			},
		} as Partial<IDialogService>);
		instantiationService.stub(INotificationService, {
			prompt: (_severity, _message, choices) => {
				notifications.push([...choices]);
				return new NoOpNotification();
			},
		} as Partial<INotificationService>);
		instantiationService.stub(ILabelService, { getHostLabel: () => 'SSH: box' });
		instantiationService.stub(IRemoteAgentHostService, { connections: [{ address: 'ssh:box', name: 'My Box', status: RemoteAgentHostConnectionStatus.connected }] });
		const access = instantiationService.createInstance(AgentHostModelAccessService);
		const service = new AgentHostClientByokLmService(upcastPartial<IAgentHostByokLmHandler>({
			onDidDelta: Event.None,
			listModels: async (_token, includeLocallyServed) => { listed.push(includeLocallyServed); return [model]; },
			chat: async value => { requests.push(value); return answered; },
		}), access);
		/** Lets the model check run, so a question can appear. */
		const settle = async () => { for (let i = 0; i < 10; i++) { await Promise.resolve(); } };
		return { access, service, instantiationService, storageService, questions, notifications, requests, listed, settle };
	}

	test('asks once, shares the question between parallel requests and remembers the answer', async () => {
		const first = createFixture();
		const provider = first.service.createProvider('ssh:box');
		const answers = [provider.chat(request, CancellationToken.None), provider.chat(request, CancellationToken.None)];
		await first.settle();
		const waiting = { questions: first.questions.length, requests: first.requests.length };
		first.questions[0].answer.complete(true);
		const results = await Promise.all(answers);
		await provider.chat(request, CancellationToken.None);

		// A new window with the same storage.
		const second = createFixture(first.storageService);
		await second.service.createProvider('ssh:box').chat(request, CancellationToken.None);

		assert.deepStrictEqual({ waiting, message: first.questions[0].prompt.message, results, asked: [first.questions.length, second.questions.length], requests: [first.requests.length, second.requests.length] }, {
			waiting: { questions: 1, requests: 0 },
			message: 'Allow "My Box" to use your Teenva AI model?',
			results: [answered, answered],
			asked: [1, 0],
			requests: [3, 1],
		});
	});

	test('a denied host gets an error, one notification and access after the user allows it', async () => {
		const { service, questions, notifications, requests, settle } = createFixture();
		const provider = service.createProvider('ssh:box');
		const first = provider.chat(request, CancellationToken.None);
		await settle();
		questions[0].answer.complete(false);
		const results = [await first, await provider.chat(request, CancellationToken.None), await provider.chat(request, CancellationToken.None)];
		const beforeAllow = { asked: questions.length, notifications: notifications.length, requests: requests.length };
		notifications[0][0].run();
		assert.deepStrictEqual({ results, beforeAllow, afterAllow: await provider.chat(request, CancellationToken.None) }, {
			results: [denied, denied, denied],
			beforeAllow: { asked: 1, notifications: 1, requests: 0 },
			afterAllow: answered,
		});
	});

	test('asks for each host, and again after the answer was forgotten', async () => {
		const { access, service, questions, settle } = createFixture();
		access.setAllowed('ssh:box', true);
		const other = service.createProvider('vscode-remote://ssh-remote+box').chat(request, CancellationToken.None);
		await settle();
		questions[0].answer.complete(false);
		await other;
		access.setAllowed('ssh:box', undefined);
		const again = service.createProvider('ssh:box').chat(request, CancellationToken.None);
		await settle();
		questions[1].answer.complete(true);
		await again;
		assert.deepStrictEqual({ messages: questions.map(question => question.prompt.message), hosts: [...access.hosts] }, {
			messages: ['Allow "SSH: box" to use your Teenva AI model?', 'Allow "My Box" to use your Teenva AI model?'],
			hosts: [['vscode-remote://ssh-remote+box', false], ['ssh:box', true]],
		});
	});

	test('a stopped request does not wait for the answer, which still counts', async () => {
		const { access, service, questions, requests, settle } = createFixture();
		const source = store.add(new CancellationTokenSource());
		const stopped = service.createProvider('ssh:box').chat(request, source.token);
		await settle();
		source.cancel();
		await assert.rejects(stopped, isCancellationError);
		questions[0].answer.complete(true);
		await settle();
		assert.deepStrictEqual({ hosts: [...access.hosts], requests: requests.length }, { hosts: [['ssh:box', true]], requests: 0 });
	});

	test('serves only the listed models and passes on only known options', async () => {
		const { access, service, questions, requests, listed } = createFixture();
		access.setAllowed('ssh:box', true);
		const provider = service.createProvider('ssh:box');
		const unknown = await provider.chat({ ...request, modelId: 'hidden' }, CancellationToken.None);
		await provider.chat({ ...request, modelOptions: { temperature: 0, _internal: 'x' } }, CancellationToken.None);
		assert.deepStrictEqual({ unknown: unknown.error, asked: questions.length, requests, listed }, {
			unknown: 'The model custom/hidden is not available in the editor window',
			asked: 0,
			requests: [{ ...request, modelOptions: { temperature: 0 } }],
			listed: [true, true],
		});
	});

	test('a window without the service offers no models', () => {
		const { instantiationService, service } = createFixture();
		const without = createClientByokLmProvider(instantiationService, 'ssh:box');
		instantiationService.stub(IAgentHostClientByokLmService, service);
		assert.deepStrictEqual([without, createClientByokLmProvider(instantiationService, 'ssh:box')?.isEnabled()], [undefined, true]);
	});

	test('reports the hosts that use the window\'s models', () => {
		const connectionsChanged = store.add(new Emitter<void>());
		const status = store.add(new AgentHostModelSourceStatusService());
		const results = ['new', 'old', 'starting'].map(authority => ({ authority, result: observableValue<InitializeResult | undefined>(authority, undefined) }));
		let connections = results.map(({ authority, result }) => upcastPartial<IAgentHostConnectionInfo>({ authority, connection: upcastPartial<IAgentConnection>({ initializeResult: result }) }));
		store.add(new AgentHostClientByokLmStatusContribution(upcastPartial<IAgentHostConnectionsService>({
			onDidChangeConnections: connectionsChanged.event,
			get connections() { return connections; },
		}), status));
		const states = () => results.map(({ authority }) => [status.isServing(authority), status.canServe(authority)]);
		results[0].result.set(upcastPartial<InitializeResult>({ _meta: { [AgentHostClientByokLmCapabilityMetaKey]: true } }), undefined);
		results[1].result.set(upcastPartial<InitializeResult>({}), undefined);
		const connected = states();
		connections = [];
		connectionsChanged.fire();
		assert.deepStrictEqual({ connected, disconnected: states() }, {
			connected: [[true, true], [false, false], [true, true]],
			disconnected: [[false, false], [false, false], [false, false]],
		});
	});
});
