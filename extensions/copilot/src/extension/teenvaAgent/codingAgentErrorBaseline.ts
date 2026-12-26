/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

export interface FileError {
	readonly path: string;
	readonly message: string;
}

/**
 * Remembers the errors a file had before the turn first edited it, so only errors the turn caused are reported.
 * Errors are compared by message, because an edit moves the lines. The editor knows the errors of a file only after
 * it was opened, so an old error of a file that was never open can still look new.
 */
export class ErrorBaseline {
	private readonly before = new Map<string, Map<string, number>>();

	remember(files: readonly string[]): void {
		for (const file of files) {
			if (!this.before.has(file)) {
				this.before.set(file, countByMessage(errorsOf(file)));
			}
		}
	}

	newErrors(files: readonly string[]): FileError[] {
		const found: FileError[] = [];
		for (const file of files) {
			const old = new Map(this.before.get(file));
			for (const diagnostic of errorsOf(file)) {
				const left = old.get(diagnostic.message) ?? 0;
				if (left > 0) {
					old.set(diagnostic.message, left - 1);
					continue;
				}
				found.push({ path: `${file}:${diagnostic.range.start.line + 1}`, message: diagnostic.message });
			}
		}
		return found;
	}
}

function errorsOf(file: string): vscode.Diagnostic[] {
	// 0 is DiagnosticSeverity.Error.
	return (vscode.languages?.getDiagnostics?.(vscode.Uri.file(file)) ?? []).filter(diagnostic => diagnostic.severity === 0);
}

function countByMessage(diagnostics: readonly vscode.Diagnostic[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const diagnostic of diagnostics) {
		counts.set(diagnostic.message, (counts.get(diagnostic.message) ?? 0) + 1);
	}
	return counts;
}
