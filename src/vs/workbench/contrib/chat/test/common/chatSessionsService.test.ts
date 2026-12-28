/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getAddModelsUnavailableReason } from '../../common/chatSessionsService.js';

suite('getAddModelsUnavailableReason', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the remotely running Copilot agent-host harness cannot add models', () => {
		const reason = (sessionType: string | undefined, remoteAuthority?: string) => getAddModelsUnavailableReason(sessionType, remoteAuthority, () => false) !== undefined;
		assert.deepStrictEqual({
			noHarness: reason(undefined, 'ssh-remote+host'),
			localHarnessInRemoteWindow: reason('local', 'ssh-remote+host'),
			copilotHarnessLocally: reason('agent-host-teenva'),
			copilotHarnessInRemoteWindow: reason('agent-host-teenva', 'ssh-remote+host'),
			remoteAgentHostCopilotHarness: reason('remote-my-host-teenva'),
			remoteAgentHostClaudeHarness: reason('remote-my-host-claude'),
			claudeHarnessInRemoteWindow: reason('agent-host-claude', 'ssh-remote+host'),
		}, {
			noHarness: false,
			localHarnessInRemoteWindow: false,
			copilotHarnessLocally: false,
			copilotHarnessInRemoteWindow: true,
			remoteAgentHostCopilotHarness: true,
			remoteAgentHostClaudeHarness: false,
			claudeHarnessInRemoteWindow: false,
		});
	});

	test('a remote Copilot harness can add models when its agent host uses the window or calls BYOK endpoints directly', () => {
		const servable = new Set(['local', 'my-host']);
		const reason = (sessionType: string, remoteAuthority?: string) => getAddModelsUnavailableReason(sessionType, remoteAuthority, authority => servable.has(authority)) !== undefined;
		assert.deepStrictEqual({
			copilotHarnessInRemoteWindow: reason('agent-host-teenva', 'ssh-remote+host'),
			remoteAgentHostCopilotHarness: reason('remote-my-host-teenva'),
			otherRemoteAgentHostCopilotHarness: reason('remote-other-host-teenva'),
			cloudSandboxTask: reason('cloud-sandbox-task', 'ssh-remote+host'),
		}, {
			copilotHarnessInRemoteWindow: false,
			remoteAgentHostCopilotHarness: false,
			otherRemoteAgentHostCopilotHarness: true,
			// Connects through a relay, which is never given keys.
			cloudSandboxTask: true,
		});
	});
});
