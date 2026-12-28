/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITeenvaSuggestionModelService } from '../../../../../../platform/teenvaSuggestions/common/teenvaSuggestionModel';
import { Schemas } from '../../../../../../util/vs/base/common/network';
import { URI } from '../../../../../../util/vs/base/common/uri';

/** The file on disk behind a document, so that hooks also see notebook cells. */
function suggestionFile(uri: string): { scheme: string; fsPath: string } {
	const { scheme, fsPath } = URI.parse(uri);
	return { scheme: scheme === Schemas.vscodeNotebookCell ? Schemas.file : scheme, fsPath };
}

export async function mayRead(modelService: ITeenvaSuggestionModelService, uri: string): Promise<boolean> {
	try {
		return await modelService.mayRead(suggestionFile(uri));
	} catch {
		return false;
	}
}

export function didAccept(modelService: ITeenvaSuggestionModelService, uri: string): void {
	modelService.didAccept(suggestionFile(uri));
}
