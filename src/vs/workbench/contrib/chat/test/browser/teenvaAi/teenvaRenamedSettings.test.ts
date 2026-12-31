/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ExtensionStorageService } from '../../../../../../platform/extensionManagement/common/extensionStorage.js';
import product from '../../../../../../platform/product/common/product.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { createRenamedSettingsMigrations } from '../../../browser/teenvaAi/teenvaRenamedSettings.js';
import { reviveSerializedAgent } from '../../../common/participants/chatAgents.js';

suite('Data from before the agent was renamed', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('settings move to their new name, and a value under the new name wins', async () => {
		const migrations = createRenamedSettingsMigrations(['editor.fontSize', 'teenva.agent.enable']);
		const migrate = (values: Record<string, unknown>) => migrations[0].migrateFn(values['github.copilot.enable'], key => values[key]);
		assert.deepStrictEqual({
			keys: migrations.map(migration => migration.key),
			onlyOld: await migrate({ 'github.copilot.enable': false }),
			both: await migrate({ 'github.copilot.enable': false, 'teenva.agent.enable': true }),
		}, {
			keys: ['github.copilot.enable'],
			onlyOld: [['teenva.agent.enable', { value: false }], ['github.copilot.enable', { value: undefined }]],
			both: [['github.copilot.enable', { value: undefined }]],
		});
	});

	test('settings with a name of their own move to it', async () => {
		const migrations = createRenamedSettingsMigrations(['teenva.agent.codingPolicies.enabled', 'chat.defaultToTeenvaHarness']);
		assert.deepStrictEqual(await Promise.all(migrations.map(async migration => [migration.key, await migration.migrateFn(false, () => undefined)])), [
			['teenva.agent.useCopilotLoop', [['teenva.agent.codingPolicies.enabled', { value: false }], ['teenva.agent.useCopilotLoop', { value: undefined }]]],
			['chat.defaultToCopilotHarness', [['chat.defaultToTeenvaHarness', { value: false }], ['chat.defaultToCopilotHarness', { value: undefined }]]],
		]);
	});

	test('stored data of the extension moves to its new ID', () => {
		const storage = store.add(new InMemoryStorageService());
		const service = store.add(new ExtensionStorageService(storage, { _serviceBrand: undefined, ...product } as IProductService, new NullLogService()));
		assert.deepStrictEqual([service.getSourceExtensionToMigrate('Teenva.agent-chat'), service.getSourceExtensionToMigrate('other.extension')], ['GitHub.copilot-chat', undefined]);
	});

	test('saved chats continue with the same agent', () => {
		const revive = (id: string) => reviveSerializedAgent({ id, name: 'agent', metadata: {}, slashCommands: [], disambiguation: [], locations: [], modes: [] } as unknown as Parameters<typeof reviveSerializedAgent>[0]).id;
		assert.deepStrictEqual([revive('github.copilot.editsAgent'), revive('teenva.agent.default'), revive('other.agent')], ['teenva.agent.editsAgent', 'teenva.agent.default', 'other.agent']);
	});
});
