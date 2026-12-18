import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	decisionExemplarsEnabled,
	listDecisionExemplars,
	maybeDecisionExemplarBlock,
	renderDecisionExemplar,
	selectDecisionExemplar,
} from '../src/knowledge/decision-exemplars.ts';

describe('decision exemplars', () => {
	it('is off by default and on for 1/on/true', () => {
		assert.equal(decisionExemplarsEnabled({}), false);
		assert.equal(decisionExemplarsEnabled({ TEENVA_DECISION_EXEMPLARS: '1' }), true);
		assert.equal(decisionExemplarsEnabled({ TEENVA_DECISION_EXEMPLARS: 'on' }), true);
		assert.equal(decisionExemplarsEnabled({ TEENVA_DECISION_EXEMPLARS: 'false' }), false);
	});

	it('selects rename playbook for a rename prompt', () => {
		const ex = selectDecisionExemplar('Rename openDatabase to openDb and update its call sites');
		assert.ok(ex);
		assert.equal(ex!.id, 'rename-export-callers');
	});

	it('selects verify playbook for a bug-fix prompt', () => {
		const ex = selectDecisionExemplar('Fix the off-by-one bug in parseConfig and verify with a test');
		assert.ok(ex);
		assert.equal(ex!.id, 'verify-before-finish');
	});

	it('returns null below min score', () => {
		assert.equal(selectDecisionExemplar('hello world'), null);
	});

	it('renders steps and anti-patterns', () => {
		const ex = listDecisionExemplars()[0]!;
		const text = renderDecisionExemplar(ex);
		assert.match(text, /Decision playbook/);
		assert.match(text, /### Steps/);
		assert.match(text, /### Avoid/);
	});

	it('maybeDecisionExemplarBlock respects the env gate', () => {
		assert.equal(maybeDecisionExemplarBlock('Fix the bug and verify', {}), null);
		const block = maybeDecisionExemplarBlock('Fix the bug and verify', { TEENVA_DECISION_EXEMPLARS: 'on' });
		assert.ok(block);
		assert.match(block!, /verify-before-finish|Fix then prove/);
	});
});
