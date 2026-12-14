/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { deleteChatSession } from '../../../../browser/widgetHosts/viewPane/chatHistoryMenu.js';
import { LocalChatSessionUri } from '../../../../common/model/chatUri.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';

suite('ChatHistoryMenu', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('deleteChatSession removes local history entry', async () => {
		const sessionResource = LocalChatSessionUri.forSession('local-delete-1');
		const removed: URI[] = [];
		const cleared: URI[] = [];
		const commands: string[] = [];

		await deleteChatSession(sessionResource, {
			chatService: {
				removeHistoryEntry: async (resource: URI) => { removed.push(resource); },
			} as never,
			chatSessionsService: {
				deleteChatSessionItem: async () => { throw new Error('should not delete contributed session'); },
			} as never,
			chatWidgetService: {
				getWidgetBySessionResource: (resource: URI) => ({
					clear: async () => { cleared.push(resource); },
				}),
			} as never,
			commandService: {
				executeCommand: async (id: string) => { commands.push(id); return undefined; },
			} as never,
		});

		assert.strictEqual(removed.length, 1);
		assert.strictEqual(removed[0].toString(), sessionResource.toString());
		assert.strictEqual(cleared.length, 1);
		assert.ok(commands.some(c => c.includes('deleteSessionFromCloud')));
	});

	test('deleteChatSession deletes contributed session items', async () => {
		const sessionResource = URI.parse('vscode-chat-session://provider/session-1');
		const deleted: URI[] = [];

		await deleteChatSession(sessionResource, {
			chatService: {
				removeHistoryEntry: async () => { throw new Error('should not remove local history'); },
			} as never,
			chatSessionsService: {
				deleteChatSessionItem: async (resource: URI, _token: CancellationToken) => { deleted.push(resource); },
			} as never,
			chatWidgetService: {
				getWidgetBySessionResource: () => undefined,
			} as never,
			commandService: {
				executeCommand: async () => undefined,
			} as never,
		});

		assert.strictEqual(deleted.length, 1);
		assert.strictEqual(deleted[0].toString(), sessionResource.toString());
	});
});
