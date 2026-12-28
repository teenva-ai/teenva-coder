/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { consultHook } from '../../../../../../teenva-agent/src/index.ts';
import { ITeenvaSuggestionModel, ITeenvaSuggestionModelService, toSuggestionModel } from '../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { Emitter } from '../../../util/vs/base/common/event';
import { Disposable } from '../../../util/vs/base/common/lifecycle';
import { createWorkspaceHook } from '../../teenvaAgent/workspaceHooks';

const RESOLVE_COMMAND = 'teenva.ai.resolveRuntimeModel';
const MODEL_ID = 'teenva-ai';

export class TeenvaSuggestionModelService extends Disposable implements ITeenvaSuggestionModelService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeModel = this._register(new Emitter<void>());
	readonly onDidChangeModel = this._onDidChangeModel.event;

	private _model: ITeenvaSuggestionModel | undefined;
	get model(): ITeenvaSuggestionModel | undefined { return this._model; }

	/** Only the newest read may set the model. */
	private _reads = 0;

	constructor() {
		super();
		this._register(vscode.lm.onDidChangeChatModels(() => { void this.refresh(); }));
		void this.refresh();
	}

	async refresh(): Promise<ITeenvaSuggestionModel | undefined> {
		const read = ++this._reads;
		let model: ITeenvaSuggestionModel | undefined;
		try {
			model = toSuggestionModel(await vscode.commands.executeCommand(RESOLVE_COMMAND, MODEL_ID));
		} catch {
			model = undefined;
		}
		if (read === this._reads && JSON.stringify(model) !== JSON.stringify(this._model)) {
			this._model = model;
			this._onDidChangeModel.fire();
		}
		return this._model;
	}

	async mayRead(file: { readonly scheme: string; readonly fsPath: string }): Promise<boolean> {
		const hook = await this._hook(file);
		if (!hook) {
			return true;
		}
		const decision = await consultHook(hook, { event: 'beforeTabFileRead', path: file.fsPath, tool: 'tab' }, false);
		return decision.proceed;
	}

	didAccept(file: { readonly scheme: string; readonly fsPath: string }): void {
		void this._hook(file)
			.then(hook => hook && consultHook(hook, { event: 'afterTabFileEdit', path: file.fsPath, tool: 'tab' }, false))
			.catch(() => undefined);
	}

	private async _hook(file: { readonly scheme: string; readonly fsPath: string }) {
		if (file.scheme !== 'file') {
			return undefined;
		}
		const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file.fsPath))?.uri.fsPath;
		return root ? createWorkspaceHook(root) : undefined;
	}
}
