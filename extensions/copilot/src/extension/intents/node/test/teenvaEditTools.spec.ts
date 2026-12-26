/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { IEndpointProvider } from '../../../../platform/endpoint/common/endpointProvider';
import { MockEndpoint } from '../../../../platform/endpoint/test/node/mockEndpoint';
import { ITestingServicesAccessor } from '../../../../platform/test/node/services';
import { TestWorkspaceService } from '../../../../platform/test/node/testWorkspaceService';
import { IWorkspaceService } from '../../../../platform/workspace/common/workspaceService';
import { NullWorkspaceFileIndex } from '../../../../platform/workspaceChunkSearch/node/nullWorkspaceFileIndex';
import { IWorkspaceFileIndex } from '../../../../platform/workspaceChunkSearch/node/workspaceFileIndex';
import { Event } from '../../../../util/vs/base/common/event';
import { URI } from '../../../../util/vs/base/common/uri';
import { SyncDescriptor } from '../../../../util/vs/platform/instantiation/common/descriptors';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { TestChatRequest } from '../../../test/node/testHelpers';
import { ToolName } from '../../../tools/common/toolNames';
import { getAgentTools } from '../agentIntent';

describe('getAgentTools edit tools for custom endpoints', () => {
	let accessor: ITestingServicesAccessor;
	let instantiationService: IInstantiationService;

	beforeAll(() => {
		const services = createExtensionUnitTestingServices();
		services.define(IWorkspaceFileIndex, new SyncDescriptor(NullWorkspaceFileIndex));
		services.define(IWorkspaceService, new SyncDescriptor(TestWorkspaceService, [[URI.file('/workspace')], []]));
		// The tests pass their own endpoint, so nothing is looked up here.
		services.define(IEndpointProvider, { _serviceBrand: undefined, onDidModelsRefresh: Event.None } as Partial<IEndpointProvider> as IEndpointProvider);
		accessor = services.createTestingAccessor();
		instantiationService = accessor.get(IInstantiationService);
	});

	afterAll(() => {
		accessor.dispose();
	});

	async function editToolsFor(modelId: string): Promise<string[]> {
		const endpoint = Object.assign(instantiationService.createInstance(MockEndpoint, modelId), { modelProvider: 'customendpoint', isExtensionContributed: true });
		const tools = await instantiationService.invokeFunction(getAgentTools, new TestChatRequest('fix the bug in src/app.ts'), endpoint);
		const editTools: string[] = [ToolName.EditFile, ToolName.ReplaceString, ToolName.MultiReplaceString, ToolName.ApplyPatch];
		return tools.map(tool => tool.name).filter(name => editTools.includes(name)).sort();
	}

	test('teenva-ai gets replace_string_in_file and not insert_edit_into_file', async () => {
		expect(await editToolsFor('teenva-ai')).toEqual([ToolName.ReplaceString]);
	});

	test('another custom endpoint model keeps insert_edit_into_file', async () => {
		expect(await editToolsFor('gemma4')).toEqual([ToolName.EditFile, ToolName.ReplaceString]);
	});
});
