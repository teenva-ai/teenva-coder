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

/**
 * The migrations that move the values of settings from their name before the agent was renamed. A value that
 * is already set under the new name wins.
 */
export function createRenamedSettingsMigrations(settingIds: Iterable<string>): ConfigurationMigration[] {
	const migrations: ConfigurationMigration[] = [];
	for (const id of settingIds) {
		if (!id.startsWith(PREFIX)) {
			continue;
		}
		const oldId = PREFIX_BEFORE_RENAME + id.substring(PREFIX.length);
		migrations.push({
			key: oldId,
			migrateFn: (value, valueAccessor) => valueAccessor(id) === undefined
				? [[id, { value }], [oldId, { value: undefined }]]
				: [[oldId, { value: undefined }]],
		});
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
