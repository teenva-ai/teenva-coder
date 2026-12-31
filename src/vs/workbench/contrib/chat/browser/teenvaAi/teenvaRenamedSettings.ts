/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ConfigurationMigration, Extensions, IConfigurationMigrationRegistry } from '../../../../common/configuration.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';

const PREFIX = 'teenva.agent.';
const PREFIX_BEFORE_RENAME = 'github.copilot.';

/** Settings that got a new name of their own, mapped from the old name to the new one. */
const RENAMED_SETTINGS: readonly (readonly [string, string])[] = [
	['teenva.agent.useCopilotLoop', 'teenva.agent.codingPolicies.enabled'],
	['teenva.agent.chat.copilotDebugCommand.enabled', 'teenva.agent.chat.teenvaDebugCommand.enabled'],
	[PREFIX_BEFORE_RENAME + 'chat.copilotDebugCommand.enabled', 'teenva.agent.chat.teenvaDebugCommand.enabled'],
	['chat.editor.preferCopilotHarness', 'chat.editor.preferTeenvaHarness'],
	['chat.defaultToCopilotHarness', 'chat.defaultToTeenvaHarness'],
	['chat.copilotHarnessIntroduction.mode', 'chat.teenvaHarnessIntroduction.mode'],
];

function createMigration(oldId: string, id: string): ConfigurationMigration {
	return {
		key: oldId,
		migrateFn: (value, valueAccessor) => valueAccessor(id) === undefined
			? [[id, { value }], [oldId, { value: undefined }]]
			: [[oldId, { value: undefined }]],
	};
}

/**
 * The migrations that move the values of settings from their name before the agent was renamed. A value that
 * is already set under the new name wins.
 */
export function createRenamedSettingsMigrations(settingIds: Iterable<string>): ConfigurationMigration[] {
	const migrations: ConfigurationMigration[] = [];
	const renamed = new Set(RENAMED_SETTINGS.map(([, id]) => id));
	const registered = new Set(settingIds);
	for (const id of registered) {
		if (id.startsWith(PREFIX) && !renamed.has(id)) {
			migrations.push(createMigration(PREFIX_BEFORE_RENAME + id.substring(PREFIX.length), id));
		}
	}
	for (const [oldId, id] of RENAMED_SETTINGS) {
		if (registered.has(id)) {
			migrations.push(createMigration(oldId, id));
		}
	}
	return migrations;
}

class TeenvaRenamedSettingsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.teenvaRenamedSettings';

	constructor(@IExtensionService extensionService: IExtensionService) {
		super();
		// A value can only be written once the extension has registered the setting.
		void extensionService.whenInstalledExtensionsRegistered().then(() => {
			if (this._store.isDisposed) {
				return;
			}
			const settings = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties();
			Registry.as<IConfigurationMigrationRegistry>(Extensions.ConfigurationMigration).registerConfigurationMigrations(createRenamedSettingsMigrations(Object.keys(settings)));
		});
	}
}

registerWorkbenchContribution2(TeenvaRenamedSettingsContribution.ID, TeenvaRenamedSettingsContribution, WorkbenchPhase.AfterRestored);
