/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createServiceIdentifier } from '../../../util/common/services';
import { Event } from '../../../util/vs/base/common/event';

/** Where code suggestions get their answers: the teenva-ai model and API key that are set for chat. */
export interface ITeenvaSuggestionModel {
	readonly modelId: string;
	readonly apiKey: string;
	/** Chat address. "Next edit" suggestions use it. */
	readonly chatUrl: string;
	/** Base address of the plain text completions. Grey text requests go to `<base>/v1/engines/<model>/completions`. */
	readonly completionsBaseUrl: string;
}

export const ITeenvaSuggestionModelService = createServiceIdentifier<ITeenvaSuggestionModelService>('ITeenvaSuggestionModelService');

export interface ITeenvaSuggestionModelService {
	readonly _serviceBrand: undefined;

	/** The model in use, or undefined while no teenva-ai model with an API key is set. */
	readonly model: ITeenvaSuggestionModel | undefined;

	/** Fires when the address, the model or the API key changed. */
	readonly onDidChangeModel: Event<void>;

	/** Reads the model and API key again. */
	refresh(): Promise<ITeenvaSuggestionModel | undefined>;

	/** Asks the `beforeTabFileRead` hook of the project whether this file may be sent to the model. */
	mayRead(file: { readonly scheme: string; readonly fsPath: string }): Promise<boolean>;

	/** Tells the `afterTabFileEdit` hook of the project that a suggestion was accepted. */
	didAccept(file: { readonly scheme: string; readonly fsPath: string }): void;
}

const CHAT_PATH = /\/api(?:\/v1)?\/chat\/completions\/?$/;

/** The completions address that belongs to a chat address, or undefined when it is not a Teenva server. */
export function completionsBaseUrl(chatUrl: string): string | undefined {
	try {
		const url = new URL(chatUrl);
		if (!CHAT_PATH.test(url.pathname)) {
			return undefined;
		}
		return url.origin + url.pathname.replace(CHAT_PATH, '/api/v1/code-suggestions');
	} catch {
		return undefined;
	}
}

/** Turns the answer of the `teenva.ai.resolveRuntimeModel` command into a suggestion model. */
export function toSuggestionModel(value: unknown): ITeenvaSuggestionModel | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const { url, modelId, apiKey } = value as Record<string, unknown>;
	if (typeof url !== 'string' || typeof modelId !== 'string' || !modelId || typeof apiKey !== 'string' || !apiKey) {
		return undefined;
	}
	const base = completionsBaseUrl(url);
	return base ? { modelId, apiKey, chatUrl: url, completionsBaseUrl: base } : undefined;
}
