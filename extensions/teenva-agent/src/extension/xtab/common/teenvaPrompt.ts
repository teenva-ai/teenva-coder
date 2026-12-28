/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { NoNextEditReason } from '../../../platform/inlineEdits/common/statelessNextEditProvider';
import { findLastIdx } from '../../../util/vs/base/common/arraysFind';
import { getEditDiffHistory } from './diffHistoryForPrompt';
import { FetchStreamError } from './fetchStreamError';
import type { PromptPieces, UserPromptResult } from './promptCrafting';
import { toUniquePath } from './promptCraftingUtils';
import { PromptTags } from './tags';

export const teenvaSystemPrompt = `You predict the next edit a programmer will make in a file, based on the edits they just made.

You get the recent edits as a diff, the current file, and the edit window: the part of the current file you may change. ${PromptTags.CURSOR} marks the cursor.

Finish what the recent edits started: update uses of something that was renamed, callers of a changed signature, matching fields, types and similar lines, or a misspelled name. Never undo a recent edit. Do not add features, comments or formatting that the recent edits do not ask for.

Think only a few short sentences, then answer.

Reply with only the full new text of the edit window, every line of it, without ${PromptTags.CURSOR}. No explanation and no markdown fence. If nothing needs to change, reply with the edit window exactly as it is.`;

/** The user message for `teenva-ai`: recent edits, current file, problems, edit window. */
export function getTeenvaUserPrompt(pieces: PromptPieces): UserPromptResult {
	const { activeDoc, currentDocument, editWindowLinesRange, xtabHistory, computeTokens, opts } = pieces;
	const path = toUniquePath(activeDoc.id, activeDoc.workspaceRoot?.path);

	const diff = getEditDiffHistory(activeDoc, xtabHistory, new Set([activeDoc.id]), computeTokens, opts.diffHistory, [], undefined);
	const editHistory = `Recent edits, oldest first:\n<recent_edits>\n${diff.promptPiece.trimEnd()}\n</recent_edits>`;

	const currentFile = `Current file ${path}:\n<current_file>\n${pieces.taggedCurrentDocLines.join('\n')}\n</current_file>`;

	const problems = opts.lintOptions ? pieces.lintErrors.getFormattedLintErrors(opts.lintOptions).split('\n').slice(1, -1).join('\n').trim() : '';
	const lintErrors = problems ? `Errors the editor shows (line numbers start at 0):\n${problems}` : '';

	const windowLines = currentDocument.lines.slice(editWindowLinesRange.start, editWindowLinesRange.endExclusive);
	const cursorLine = currentDocument.cursorLineOffset - editWindowLinesRange.start;
	const column = currentDocument.cursorPosition.column - 1;
	if (windowLines[cursorLine] !== undefined) {
		windowLines[cursorLine] = windowLines[cursorLine].slice(0, column) + PromptTags.CURSOR + windowLines[cursorLine].slice(column);
	}
	const editWindow = `Edit window (lines ${editWindowLinesRange.start + 1}-${editWindowLinesRange.endExclusive}):\n<edit_window>\n${windowLines.join('\n')}\n</edit_window>`;

	const prompt = [editHistory, currentFile, lintErrors, editWindow].filter(section => section).join('\n\n');

	return {
		prompt,
		nDiffsInPrompt: diff.nDiffs,
		neighborSnippetsResult: undefined,
		sectionTokens: {
			recentlyViewed: 0,
			currentFile: computeTokens(currentFile),
			lintErrors: computeTokens(lintErrors),
			editHistory: computeTokens(editHistory),
			areaAroundCodeToEdit: computeTokens(editWindow),
			cursorLocation: 0,
			relatedInformation: 0,
			postScript: 0,
			overhead: computeTokens(prompt) - computeTokens(currentFile) - computeTokens(lintErrors) - computeTokens(editHistory) - computeTokens(editWindow),
			userPromptTotal: computeTokens(prompt),
			systemPrompt: 0,
			recentlyViewedSubsections: { recentlyViewedFiles: 0, languageContext: 0, neighborFiles: 0 },
		},
	};
}

const isBlank = (line: string) => line.trim() === '';
const isFence = (line: string) => /^\s*```[\w.+#-]*\s*$/.test(line);
const isTag = (line: string) => /^\s*<\/?edit_window>\s*$/.test(line);

/**
 * Lines the answer up with the edit window: no markdown fence around it, and the blank lines at the start and end
 * that models like to drop are put back. An empty or far too short answer ends the stream with `noSuggestions`.
 */
export async function* cleanEditWindowLines(answer: AsyncIterable<string>, editWindowLines: readonly string[], noSuggestions: NoNextEditReason): AsyncIterable<string> {
	const windowStart = Math.max(0, editWindowLines.findIndex(line => !isBlank(line)));
	const windowEnd = findLastIdx(editWindowLines, line => !isBlank(line)) + 1;
	const windowHasFence = editWindowLines.some(isFence);
	const minLines = windowEnd / 2;

	let fenced = false;
	let nLines = 0;
	let held: string[] = []; // not passed on yet: the answer is still too short, or the lines may belong to its end

	for await (const line of answer) {
		if (isTag(line)) {
			continue;
		}
		if (nLines === 0) {
			if (isBlank(line)) {
				held.push(line);
				continue;
			}
			if (!fenced && isFence(line) && !isFence(editWindowLines[windowStart] ?? '')) {
				fenced = true;
				held = [];
				continue;
			}
			if (line === editWindowLines[windowStart]) {
				held = editWindowLines.slice(0, windowStart);
			}
		} else if (fenced && !windowHasFence && isFence(line)) {
			break;
		}
		held.push(line);
		nLines++;
		if (nLines >= minLines && !isBlank(line) && !isFence(line)) {
			yield* held;
			held = [];
		}
	}

	if (fenced && windowHasFence) {
		held = held.slice(0, Math.max(0, findLastIdx(held, isFence)));
	}
	held = held.slice(0, findLastIdx(held, line => !isBlank(line)) + 1);
	if (nLines === 0 || nLines < minLines) {
		throw new FetchStreamError(noSuggestions);
	}
	yield* held;
	if (windowEnd > 0) {
		yield* editWindowLines.slice(windowEnd);
	}
}
