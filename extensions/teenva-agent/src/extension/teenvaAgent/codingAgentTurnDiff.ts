/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import * as vscode from 'vscode';

/** Larger files are left out of the diff. */
const MAX_FILE_BYTES = 400_000;

/** What one turn changed: remembers each file before its first edit and compares it with the file now. */
export class TurnDiff {
	/** Undefined when the file was too large or could not be read. An empty text when it did not exist. */
	private readonly before = new Map<string, string | undefined>();

	async remember(files: readonly string[]): Promise<void> {
		for (const file of files) {
			if (!this.before.has(file)) {
				this.before.set(file, await currentText(file));
			}
		}
	}

	/** The text from before this turn. Empty for a new file, undefined when it is not known. */
	textBefore(file: string): string | undefined {
		return this.before.get(file);
	}

	/** Undefined when nothing can be shown. */
	async unified(files: readonly string[], root: string): Promise<string | undefined> {
		const parts: string[] = [];
		for (const file of files) {
			const before = this.before.get(file);
			const after = await currentText(file);
			if (before === undefined || after === undefined || before === after) {
				continue;
			}
			const name = path.relative(root, file).split(path.sep).join('/');
			parts.push(createTwoFilesPatch(before ? `a/${name}` : '/dev/null', after ? `b/${name}` : '/dev/null', before, after, undefined, undefined, { context: 5 }));
		}
		return parts.length > 0 ? parts.join('\n') : undefined;
	}
}

/** The text of a file that is open with unsaved changes. */
export function unsavedText(file: string): string | undefined {
	return (vscode.workspace?.textDocuments ?? []).find(document => document.isDirty && document.uri.scheme === 'file' && document.uri.fsPath === file)?.getText();
}

async function currentText(file: string): Promise<string | undefined> {
	const unsaved = unsavedText(file);
	if (unsaved !== undefined) {
		return unsaved;
	}
	try {
		return (await stat(file)).size > MAX_FILE_BYTES ? undefined : await readFile(file, 'utf8');
	} catch (err) {
		return (err as { code?: string }).code === 'ENOENT' ? '' : undefined;
	}
}
