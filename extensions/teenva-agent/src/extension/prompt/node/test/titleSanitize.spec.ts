/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test } from 'vitest';
import { sanitizeChatTitle } from '../title';

describe('sanitizeChatTitle', () => {
	test('keeps short titles', () => {
		expect(sanitizeChatTitle('Git rebase')).toBe('Git rebase');
		expect(sanitizeChatTitle('React useState')).toBe('React useState');
	});

	test('caps at three words and strips quotes/punctuation', () => {
		expect(sanitizeChatTitle('"Fix the login form bug please."')).toBe('Fix the login');
		expect(sanitizeChatTitle('  Install Python packages today  ')).toBe('Install Python packages');
	});

	test('returns empty for blank input', () => {
		expect(sanitizeChatTitle('   ')).toBe('');
		expect(sanitizeChatTitle('""')).toBe('');
	});
});
