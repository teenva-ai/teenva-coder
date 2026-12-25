/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { EMPTY_TURN_NUDGE, isEmptyAgentTurn } from './codingAgentLoopPolicy';

describe('isEmptyAgentTurn', () => {
	it('is true when there are no tool calls and no visible text', () => {
		expect(isEmptyAgentTurn(0, '')).toBe(true);
		expect(isEmptyAgentTurn(0, '   \n\t')).toBe(true);
		expect(isEmptyAgentTurn(0, undefined)).toBe(true);
	});

	it('is false when the model wrote a reply', () => {
		expect(isEmptyAgentTurn(0, 'Here is the Hotelbeds summary.')).toBe(false);
	});

	it('is false when the model called a tool (even with no text)', () => {
		expect(isEmptyAgentTurn(1, '')).toBe(false);
		expect(isEmptyAgentTurn(3, 'looking…')).toBe(false);
	});

	it('exports a nudge that asks for a visible answer', () => {
		expect(EMPTY_TURN_NUDGE).toMatch(/no user-visible reply/i);
		expect(EMPTY_TURN_NUDGE).toMatch(/empty message/i);
	});
});
