/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BasePromptElementProps, PromptElement } from '@vscode/prompt-tsx';
import { Tag } from '../prompts/node/base/tag';
import { codingAgentBugReportNote, codingAgentModeChangeNoticeForTurn, codingAgentUserInputMode } from './codingAgentModePrompt';
import { useCopilotAgentLoop } from './copilotLoopSetting';

export interface CodingAgentUserInputStampProps extends BasePromptElementProps {
	/** Chat mode name from the editor, before {@link codingAgentUserInputMode}. */
	readonly modeName?: string;
	/** False on the first user message of the conversation. */
	readonly hasPreviousTurn?: boolean;
	/** Mode name stored on the previous turn. Missing means agent. */
	readonly previousModeName?: string;
	/** The user's own text. The same text gives the same note in the history, so the cached prefix stays valid. */
	readonly message?: string;
}

/**
 * Wraps a user message as `<user_input mode="plan">` while the Copilot agent loop is on.
 * A mode change adds one line inside that wrapper. Copilot's own query tag stays outside it.
 */
export class CodingAgentUserInputStamp extends PromptElement<CodingAgentUserInputStampProps> {
	render() {
		if (!useCopilotAgentLoop()) {
			return <>{this.props.children}</>;
		}
		const mode = codingAgentUserInputMode(this.props.modeName);
		const notice = codingAgentModeChangeNoticeForTurn(
			this.props.hasPreviousTurn === true,
			this.props.previousModeName,
			this.props.modeName,
		);
		const bugNote = codingAgentBugReportNote(this.props.modeName, this.props.message);
		return <Tag name='user_input' attrs={{ mode }}>
			{notice ? <>{notice}<br /></> : undefined}
			{this.props.children}
			{bugNote ? <><br />{bugNote}</> : undefined}
		</Tag>;
	}
}
