/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, suite, test } from 'vitest';
import { MockEndpoint } from '../../../../platform/endpoint/test/node/mockEndpoint';
import { IVSCodeExtensionContext } from '../../../../platform/extContext/common/extensionContext';
import { IFileSystemService } from '../../../../platform/filesystem/common/fileSystemService';
import { MockFileSystemService } from '../../../../platform/filesystem/node/test/mockFileSystemService';
import { messageToMarkdown } from '../../../../platform/log/common/messageStringify';
import { ITestingServicesAccessor } from '../../../../platform/test/node/services';
import { URI } from '../../../../util/vs/base/common/uri';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { UserMessage, PromptElement, BasePromptElementProps } from '@vscode/prompt-tsx';
import { renderPromptElement } from '../../../prompts/node/base/promptRenderer';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { MemoryContextPrompt, MemoryInstructionsPrompt } from '../memoryContextPrompt';

class MemoryPrompts extends PromptElement<BasePromptElementProps> {
	render() {
		return <UserMessage><MemoryInstructionsPrompt /><MemoryContextPrompt /></UserMessage>;
	}
}

suite('memory prompts', () => {
	const storageUri = URI.file('/test-storage');
	let accessor: ITestingServicesAccessor;
	let fileSystem: MockFileSystemService;

	beforeEach(() => {
		const services = createExtensionUnitTestingServices();
		fileSystem = new MockFileSystemService();
		services.define(IFileSystemService, fileSystem);
		services.define(IVSCodeExtensionContext, { storageUri, globalStorageUri: URI.file('/test-global') } as unknown as IVSCodeExtensionContext);
		accessor = services.createTestingAccessor();
	});

	afterEach(() => accessor.dispose());

	async function render(): Promise<string> {
		const instantiationService = accessor.get(IInstantiationService);
		const endpoint = instantiationService.createInstance(MockEndpoint, 'teenva-ai');
		const { messages } = await renderPromptElement(instantiationService, endpoint, MemoryPrompts, {});
		return messages.map(message => messageToMarkdown(message)).join('\n');
	}

	test('sends project facts to .teenva/memories.md and does not offer /memories/repo/', async () => {
		const prompt = await render();
		expect(prompt).toContain('Save a note only when the user asks you to remember something or states a lasting preference.');
		expect(prompt).toContain('its first 200 lines are already in your context');
		expect(prompt).toContain('Facts about this project belong in `.teenva/memories.md`.');
		expect(prompt).not.toContain('/memories/repo/');
	});

	test('still lists workspace notes that already exist', async () => {
		const repoDir = URI.joinPath(storageUri, 'memory-tool/memories/repo');
		fileSystem.mockDirectory(repoDir, [['build.md', 1]]);
		expect(await render()).toContain('/memories/repo/build.md');
	});
});
