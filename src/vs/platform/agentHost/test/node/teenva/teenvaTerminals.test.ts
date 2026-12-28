/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Teenva AI. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentSession } from '../../../common/agent.js';
import { parseNonPtyShellTerminalUri } from '../../../common/nonPtyShellTerminalUri.js';
import { TerminalClaimKind } from '../../../common/state/protocol/state.js';
import { buildDefaultChatUri, MessageKind, ResponsePartKind, ToolCallConfirmationReason, ToolCallStatus, ToolResultContentType, TurnState, type ToolResultContent, type Turn } from '../../../common/state/sessionState.js';
import type { ITeenvaCommandOutput } from '../../../node/teenva/teenvaRuntime.js';
import { TeenvaTerminals } from '../../../node/teenva/teenvaTerminals.js';
import { TestAgentHostTerminalManager } from '../testAgentHostTerminalManager.js';

type TerminalBlock = Extract<ToolResultContent, { type: ToolResultContentType.Terminal }>;

suite('TeenvaTerminals', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = AgentSession.uri('teenva', 'one');
	const chat = URI.parse(buildDefaultChatUri(session));

	function create() {
		const manager = store.add(new TestAgentHostTerminalManager());
		const terminals = store.add(new TeenvaTerminals({ storage: session, chat, session: () => session }, manager));
		const send = (commandId: string, phase: ITeenvaCommandOutput['phase'], more: Partial<ITeenvaCommandOutput> = {}): TerminalBlock | undefined => {
			return terminals.handle({ commandId, toolCallId: 'call', command: 'npm test', phase, ...more }) as TerminalBlock | undefined;
		};
		return { manager, terminals, send };
	}

	function turnWith(content: ToolResultContent[]): Turn {
		return {
			id: 'turn',
			message: { text: 'go', origin: { kind: MessageKind.User } },
			responseParts: [{
				kind: ResponsePartKind.ToolCall,
				toolCall: {
					status: ToolCallStatus.Completed, toolCallId: 'call', toolName: 'run_terminal', displayName: 'Run Command',
					invocationMessage: 'Running', pastTenseMessage: 'Ran', success: true, confirmed: ToolCallConfirmationReason.NotNeeded, content,
				},
			}],
			usage: undefined,
			state: TurnState.Complete,
		};
	}

	function contentOf(turn: Turn): ToolResultContent[] {
		const part = turn.responseParts[0];
		assert.ok(part.kind === ResponsePartKind.ToolCall && part.toolCall.status === ToolCallStatus.Completed);
		return part.toolCall.content ?? [];
	}

	test('creates one terminal, streams into it and ends with the exit code', () => {
		const { manager, send } = create();
		const block = send('a', 'start')!;
		assert.strictEqual(send('a', 'start'), undefined);
		assert.strictEqual(send('a', 'data', { text: 'one\n' }), undefined);
		assert.strictEqual(send('a', 'data', { text: 'two\n' }), undefined);
		const end = send('a', 'end', { exitCode: 2 });

		assert.deepStrictEqual(manager.outputTerminalsCreated, [{ uri: block.resource, title: 'npm test', claim: { kind: TerminalClaimKind.Session, session: session.toString(), chat: chat.toString(), toolCallId: 'call' } }]);
		assert.deepStrictEqual(manager.outputTerminalData, [{ uri: block.resource, data: 'one\n' }, { uri: block.resource, data: 'two\n' }]);
		assert.deepStrictEqual(manager.outputTerminalsFinalized, [{ uri: block.resource, exitCode: 2 }]);
		assert.deepStrictEqual(block, { type: ToolResultContentType.Terminal, resource: block.resource, title: 'npm test', isPty: false });
		assert.deepStrictEqual(end, { ...block, result: { exitCode: 2, preview: 'one\ntwo\n' } });
	});

	test('the link names its chat and tool call and survives parsing', () => {
		const { send } = create();
		const { resource } = send('a', 'start')!;
		const parsed = parseNonPtyShellTerminalUri(URI.parse(resource));
		assert.strictEqual(URI.parse(resource).toString(), resource);
		assert.deepStrictEqual([parsed?.chat.toString(), parsed?.toolCallId], [chat.toString(), 'call']);
	});

	test('a stopped command ends without an exit code', () => {
		const { manager, send } = create();
		const { resource } = send('a', 'start')!;
		assert.deepStrictEqual(send('a', 'end')?.result, { preview: '' });
		assert.deepStrictEqual(manager.outputTerminalsFinalized, [{ uri: resource, exitCode: undefined }]);
		assert.strictEqual(send('a', 'end'), undefined);
	});

	test('keeps two commands of one tool call apart', () => {
		const { send } = create();
		const first = send('a', 'start')!;
		const second = send('b', 'start')!;
		assert.notStrictEqual(first.resource, second.resource);
		send('b', 'data', { text: 'from b' });
		send('a', 'data', { text: 'from a' });
		assert.deepStrictEqual([send('a', 'end', { exitCode: 0 })?.result?.preview, send('b', 'end', { exitCode: 0 })?.result?.preview], ['from a', 'from b']);
	});

	test('a background command goes on while other tool calls run', () => {
		const { manager, send } = create();
		const { resource } = send('server', 'start', { background: true })!;
		send('b', 'start', { toolCallId: 'next' });
		send('b', 'end', { toolCallId: 'next', exitCode: 0 });
		send('server', 'data', { background: true, text: 'ready' });
		assert.deepStrictEqual(manager.outputTerminalData, [{ uri: resource, data: 'ready' }]);
		assert.deepStrictEqual(send('server', 'end', { background: true, exitCode: 0 })?.result, { exitCode: 0, preview: 'ready' });
	});

	test('removes colors, also when a color code is split', () => {
		const { manager, send } = create();
		send('a', 'start');
		send('a', 'data', { text: '\x1b[31mred\x1b[3' });
		send('a', 'data', { text: '9m plain' });
		assert.strictEqual(manager.outputTerminalData.map(item => item.data).join(''), 'red plain');
	});

	test('saves only the end of a long output', () => {
		const { send } = create();
		send('a', 'start');
		for (let index = 0; index < 100; index++) {
			send('a', 'data', { text: `${index} ${'x'.repeat(1000)}\n` });
		}
		const preview = send('a', 'end', { exitCode: 0 })?.result?.preview ?? '';
		assert.ok(preview.length < 31_000);
		assert.ok(preview.startsWith('[Only the end of the output is kept.]\n'));
		assert.ok(preview.endsWith(`99 ${'x'.repeat(1000)}\n`));
	});

	test('keeps the newest finished terminals', () => {
		const { manager, send } = create();
		const running = send('running', 'start')!.resource;
		const resources = Array.from({ length: 52 }, (_, index) => {
			const { resource } = send(`c${index}`, 'start')!;
			send(`c${index}`, 'end', { exitCode: 0 });
			return resource;
		});
		assert.deepStrictEqual(manager.disposedTerminals, resources.slice(0, 2));
		assert.ok(!manager.disposedTerminals.includes(running));
	});

	test('dispose ends and frees all terminals and ignores later output', () => {
		const { manager, terminals, send } = create();
		const running = send('a', 'start')!.resource;
		const finished = send('b', 'start')!.resource;
		send('b', 'end', { exitCode: 0 });
		terminals.dispose();
		assert.deepStrictEqual([...manager.disposedTerminals].sort(), [running, finished].sort());
		assert.deepStrictEqual(manager.outputTerminalsFinalized.at(-1), { uri: running, exitCode: undefined });
		assert.strictEqual(send('a', 'data', { text: 'late' }), undefined);
		assert.strictEqual(send('c', 'start'), undefined);
		assert.strictEqual(manager.outputTerminalData.length, 0);
	});

	test('restore explains a lost background command and leaves the rest alone', () => {
		const { terminals, send } = create();
		const live = send('live', 'start')!;
		const done: ToolResultContent = { type: ToolResultContentType.Terminal, resource: 'ahp-terminal://shell/done', title: 'done', isPty: false, result: { exitCode: 0, preview: 'kept' } };
		const lost: ToolResultContent = { type: ToolResultContentType.Terminal, resource: 'ahp-terminal://shell/lost', title: 'lost', isPty: false };
		const text: ToolResultContent = { type: ToolResultContentType.Text, text: 'text' };
		const turn = turnWith([done, lost, live, text]);
		terminals.restore([turn]);
		assert.deepStrictEqual(contentOf(turn), [done, { ...lost, result: { preview: 'The output of this background command was not kept.' } }, live, text]);
	});
});
