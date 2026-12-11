/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { isRequestVM, isResponseVM } from '../../common/model/chatViewModel.js';

const RESTORE_COMMAND = 'teenva.ai.restoreCheckpoint';

/**
 * Chat timeline control. Restores the files snapshotted for this request.
 * It does not call setCheckpoint, so later messages stay in the transcript.
 */
class TeenvaRestoreCheckpointAction extends Action2 {
	constructor() {
		super({
			id: 'teenva.ai.restoreCheckpointFromTimeline',
			title: localize2('teenva.restoreFiles', "Restore Files"),
			category: localize2('teenva.ai.category', "Teenva AI"),
			f1: false,
			menu: [{
				id: MenuId.ChatMessageCheckpoint,
				group: 'navigation',
				order: 3,
				when: ContextKeyExpr.and(
					ChatContextKeys.isRequest,
					ChatContextKeys.isFirstRequest.negate(),
					ContextKeyExpr.equals('teenva.ai.checkpointAvailable', true),
				),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const item = args[0];
		const requestId = isRequestVM(item) ? item.id : isResponseVM(item) ? item.requestId : undefined;
		if (!requestId) {
			return;
		}
		await accessor.get(ICommandService).executeCommand(RESTORE_COMMAND, requestId);
	}
}

registerAction2(TeenvaRestoreCheckpointAction);
