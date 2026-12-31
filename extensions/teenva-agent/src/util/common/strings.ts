/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { commonPrefixLength } from '../vs/base/common/strings';

export function trimCommonLeadingWhitespace(lines: string[]): { trimmedLines: string[]; shortestLeadingCommonWhitespace: string } {
	let longestCommonWhitespace: string | undefined;
	for (const line of lines) {
		const leadingWhitespaceMatches = line.match(/^\s+/);
		const currentLeadingWhitespace = leadingWhitespaceMatches ? leadingWhitespaceMatches[0] : '';

		if (longestCommonWhitespace === undefined) {
			longestCommonWhitespace = currentLeadingWhitespace;
		} else {
			longestCommonWhitespace = commonLeadingStr(longestCommonWhitespace, currentLeadingWhitespace);
		}

		if (!longestCommonWhitespace || longestCommonWhitespace.length === 0) {
			// No common leading whitespace, no need to continue
			return {
				trimmedLines: lines,
				shortestLeadingCommonWhitespace: '',
			};
		}
	}

	const dedentLength = (longestCommonWhitespace ?? '').length;
	return {
		trimmedLines: lines.map(e => e.substring(dedentLength)),
		shortestLeadingCommonWhitespace: longestCommonWhitespace ?? '',
	};
}

function commonLeadingStr(str1: string, str2: string) {
	const prefixLength = commonPrefixLength(str1, str2);
	return str1.substring(0, prefixLength);
}
