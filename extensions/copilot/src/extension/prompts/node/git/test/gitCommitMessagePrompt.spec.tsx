/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from 'vitest';
import { MockEndpoint } from '../../../../../platform/endpoint/test/node/mockEndpoint';
import { messageToMarkdown } from '../../../../../platform/log/common/messageStringify';
import { IInstantiationService } from '../../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionUnitTestingServices } from '../../../../test/node/services';
import { renderPromptElement } from '../../base/promptRenderer';
import { GitCommitMessagePrompt } from '../gitCommitMessagePrompt';

test('commit message prompt asks for the one text code block the generator parses', async () => {
	const accessor = createExtensionUnitTestingServices().createTestingAccessor();
	try {
		const instantiationService = accessor.get(IInstantiationService);
		const endpoint = instantiationService.createInstance(MockEndpoint, 'teenva-ai');
		const { messages } = await renderPromptElement(instantiationService, endpoint, GitCommitMessagePrompt, {
			repositoryName: 'repo',
			branchName: 'main',
			changes: [],
			recentCommitMessages: { repository: ['fix: a'], user: [] },
		});
		const [system, user] = messages.map(message => messageToMarkdown(message));
		expect(system).toContain('Return only the message, in one code block that starts with ```text.');
		expect(system).not.toContain('step-by-step');
		expect(user).toContain('Write the commit message for the CODE CHANGES. Return only one ```text code block.\n```text\ncommit message goes here\n```');
	} finally {
		accessor.dispose();
	}
});
