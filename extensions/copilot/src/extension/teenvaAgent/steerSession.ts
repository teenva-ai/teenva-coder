/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { SteerQueue } from '../../../../../teenva-agent/src/index.ts';

let active: SteerQueue | undefined;
let listening = false;

export function openSteerQueue(): SteerQueue {
	ensureCommand();
	const queue = new SteerQueue();
	active = queue;
	return queue;
}

export function closeSteerQueue(queue: SteerQueue): void {
	if (active === queue) {
		active = undefined;
	}
}

function ensureCommand(): void {
	if (listening) {
		return;
	}
	listening = true;
	vscode.commands.registerCommand('teenva.ai.steer', async () => {
		const text = await vscode.window.showInputBox({ prompt: 'Note for the running Teenva chat', placeHolder: 'Delivered after the current tool' });
		if (!text) {
			return;
		}
		if (!active) {
			void vscode.window.showInformationMessage('No Teenva chat is running. The note was not queued.');
			return;
		}
		active.enqueue(text);
		void vscode.window.showInformationMessage('Queued. Teenva will read it after the current tool.');
	});
}
