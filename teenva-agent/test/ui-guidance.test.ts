import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { uiGuidanceBlock, workspaceHasUi } from '../src/ui-guidance.ts';

describe('UI guidance block (5.3.F1, 5.5.F2)', () => {
	it('is empty for a workspace with no UI files', () => {
		assert.equal(uiGuidanceBlock('src/server.go\nsrc/db.go'), '');
		assert.equal(workspaceHasUi(undefined), false);
	});

	it('has the token, screenshot and accessibility rules for a UI workspace', () => {
		const block = uiGuidanceBlock('src/App.tsx\nsrc/styles.css');
		assert.match(block, /^# UI work/);
		assert.match(block, /design tokens/);
		assert.match(block, /responsive-check/);
		assert.match(block, /visual-critique/);
		assert.match(block, /a11y-check/);
	});

	it('is also added when a design system block was detected', () => {
		assert.match(uiGuidanceBlock('Design system: tailwind'), /# UI work/);
	});

	it('can be switched off, and drops the accessibility line when the audit is off', () => {
		assert.equal(uiGuidanceBlock('a.tsx', { TEENVA_UI_GUIDANCE: '0' }), '');
		assert.doesNotMatch(uiGuidanceBlock('a.tsx', { TEENVA_A11Y_AUDIT: '0' }), /a11y-check/);
	});
});
