/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { BasePromptElementProps, PromptElement, SystemMessage, UserMessage } from '@vscode/prompt-tsx';
import { Diff } from '../../../../platform/git/common/gitDiffService';
import { basename } from '../../../../util/vs/base/common/path';
import { RecentCommitMessages } from '../../../prompt/common/repository';
import { ResponseTranslationRules } from '../base/responseTranslationRules';
import { SafetyRules } from '../base/safetyRules';
import { Tag } from '../base/tag';
import { CustomInstructions } from '../panel/customInstructions';
import { FilePathMode, FileVariable } from '../panel/fileVariable';
import { UnsafeCodeBlock } from '../panel/unsafeElements';

export interface GitCommitMessagePromptProps extends BasePromptElementProps {
	readonly repositoryName: string;
	readonly branchName: string;
	readonly changes: Diff[];
	readonly recentCommitMessages: RecentCommitMessages;
}

export class GitCommitMessagePrompt extends PromptElement<GitCommitMessagePromptProps> {
	render() {
		return (
			<>
				<SystemMessage priority={1000}>
					<GitCommitMessageSystemRules />
					<SafetyRules />
					<ResponseTranslationRules />
				</SystemMessage>
				<UserMessage>
					<Tag priority={850} name='repository-context'>
						# REPOSITORY DETAILS:<br />
						Repository name: {this.props.repositoryName}<br />
						Branch name: {this.props.branchName}<br />
					</Tag>
					{this.props.recentCommitMessages.user.length > 0 && (
						<Tag priority={700} name='user-commits'>
							# RECENT USER COMMITS (For reference only, do not copy!):<br />
							{this.props.recentCommitMessages.user.map(message => `- ${message}\n`).join('')}
						</Tag>
					)}
					{this.props.recentCommitMessages.repository.length > 0 && (
						<Tag priority={600} name='recent-commits'>
							# RECENT REPOSITORY COMMITS (For reference only, do not copy!):<br />
							{this.props.recentCommitMessages.repository.map(message => `- ${message}\n`).join('')}
						</Tag>
					)}
					<Tag priority={900} name='changes'>
						{this.props.changes.map((change) => (
							<>
								<Tag name='original-code' priority={800}>
									# ORIGINAL CODE:<br />
									<FileVariable
										filePathMode={FilePathMode.AsComment}
										lineNumberStyle={'legacy'}
										passPriority={true}
										variableName={basename(change.uri.toString())}
										variableValue={change.uri} />
								</Tag>
								<Tag name='code-changes' priority={900}>
									# CODE CHANGES:<br />
									<UnsafeCodeBlock code={change.diff} languageId='diff' />
								</Tag>
							</>
						))}
					</Tag>
					<Tag priority={950} name='reminder'>
						Write the commit message for the CODE CHANGES. Return only one ```text code block.<br />
						<UnsafeCodeBlock languageId='text' code='commit message goes here' />
					</Tag>
					<Tag priority={950} name='custom-instructions'>
						<CustomInstructions
							chatVariables={undefined}
							customIntroduction='When generating the commit message, please use the following custom instructions provided by the user.'
							languageId={undefined}
							includeCodeGenerationInstructions={false}
							includeCommitMessageGenerationInstructions={true} />
					</Tag>
				</UserMessage>
			</>
		);
	}
}

class GitCommitMessageSystemRules extends PromptElement {
	render() {
		return (
			<>
				Write one git commit message for the changes in CODE CHANGES. Use ORIGINAL CODE only as context.<br />
				<br />
				- Say what changed, and why when the changes make that clear.<br />
				- Follow the format and style of RECENT REPOSITORY COMMITS and RECENT USER COMMITS. Do not copy their text.<br />
				- If there are no recent commits, write a short subject line that starts with a verb, and add a body only when the change needs one.<br />
				- Leave out issue numbers, tags, and author names.<br />
				<br />
				Return only the message, in one code block that starts with ```text.<br />
			</>
		);
	}
}
