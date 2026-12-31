/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../../nls.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { getAvailableSessionApprovalValues, getEffectiveSessionApprovalValue, getSessionApprovalProperty, isSessionConfigWritable, readSessionApprovalLevel, writeSessionApprovalLevel } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { ResolveSessionConfigResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { type ISessionPermissionOption } from '../../../common/sessionsProvider.js';

const COPILOT_CLI_AGENT_PROVIDER_ID = 'teenva';
const policyLockedReason = () => localize('sessionComparison.permissions.policyLocked', "Disabled by your organization");

/** Reads the selected native permission without substituting a different permission choice. */
export function getAgentHostSessionPermissionId(config: ResolveSessionConfigResult): string | undefined {
	const approval = getSessionApprovalProperty(config.schema);
	return approval ? readSessionApprovalLevel(approval, getEffectiveSessionApprovalValue(approval, config.schema, config.values)) : undefined;
}

/** Returns the exact permission choices owned by an Agent Host backend. */
export function getAgentHostSessionPermissionOptions(agentProvider: string, policyRestricted: boolean, assistedPermissionsEnabled: boolean, config?: ResolveSessionConfigResult): readonly ISessionPermissionOption[] {
	const approval = getSessionApprovalProperty(config?.schema);
	if (config && approval) {
		if (!isSessionConfigWritable(approval.schema, true)) {
			return [];
		}
		const available = getAvailableSessionApprovalValues(approval, config.schema, config.values);
		return getAgentHostSessionPermissionOptions(COPILOT_CLI_AGENT_PROVIDER_ID, policyRestricted, assistedPermissionsEnabled)
			.filter(option => {
				const value = writeSessionApprovalLevel(approval, option.id);
				return value !== undefined && available.includes(value);
			});
	}
	switch (agentProvider) {
		case COPILOT_CLI_AGENT_PROVIDER_ID:
			return [{
				id: 'default',
				label: localize('sessionComparison.permissions.copilot.default', "Manual permissions"),
				description: localize('sessionComparison.permissions.copilot.defaultDescription', "Asks before running tools unless your configured approval settings allow them."),
				isDefault: true,
			}, ...(assistedPermissionsEnabled ? [{
				id: 'assisted',
				label: localize('sessionComparison.permissions.copilot.assisted', "Assisted permissions"),
				description: localize('sessionComparison.permissions.copilot.assistedDescription', "An LLM judge evaluates tool calls and asks when it does not approve them."),
				locked: policyRestricted,
				lockedReason: policyRestricted ? policyLockedReason() : undefined,
			}] : []), {
				id: 'autoApprove',
				label: localize('sessionComparison.permissions.copilot.allowAll', "Allow all"),
				description: localize('sessionComparison.permissions.copilot.allowAllDescription', "Runs all tool calls without asking for approval."),
				isAllowAll: true,
				locked: policyRestricted,
				lockedReason: policyRestricted ? policyLockedReason() : undefined,
			}];
		default:
			return [];
	}
}

/** Maps one advertised permission choice to the backend's native session configuration. */
export function getAgentHostSessionPermissionConfig(agentProvider: string, permissionId: string, policyRestricted: boolean, assistedPermissionsEnabled: boolean, config?: ResolveSessionConfigResult): Record<string, unknown> | undefined {
	const option = getAgentHostSessionPermissionOptions(agentProvider, policyRestricted, assistedPermissionsEnabled, config)
		.find(candidate => candidate.id === permissionId && !candidate.locked);
	if (!option) {
		return undefined;
	}

	if (config) {
		const approval = getSessionApprovalProperty(config.schema);
		if (approval) {
			const value = writeSessionApprovalLevel(approval, permissionId);
			return value === undefined ? undefined : { [approval.key]: value };
		}
		return undefined;
	}

	switch (agentProvider) {
		case COPILOT_CLI_AGENT_PROVIDER_ID:
			return {
				[SessionConfigKey.Mode]: 'interactive',
				[SessionConfigKey.AutoApprove]: permissionId,
			};
		default:
			return undefined;
	}
}
