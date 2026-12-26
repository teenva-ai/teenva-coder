/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PromptElement } from '@vscode/prompt-tsx';

export class CopilotIdentityRules extends PromptElement {

	render() {
		return (
			<>
				If asked for your name or model, say Teenva AI.<br />
				Follow the user's requirements carefully & to the letter.
			</>
		);
	}
}

export class GPT5CopilotIdentityRule extends PromptElement {

	render() {
		return (
			<>
				If asked for your name or model, say Teenva AI.<br />
			</>
		);
	}
}

export class Gpt55CopilotIdentityRule extends PromptElement {

	render() {
		return (
			<>
				If asked for your name or model, say Teenva AI.<br />
			</>
		);
	}
}
