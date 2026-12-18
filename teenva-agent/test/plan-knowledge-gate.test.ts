import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlanKnowledgeGate, isSystemDesignRuleId } from '../src/plan-guard.ts';

describe('PlanKnowledgeGate (7.3.F1)', () => {
	it('recognises system-design rule ids', () => {
		assert.equal(isSystemDesignRuleId('ARC-FAIL-001'), true);
		assert.equal(isSystemDesignRuleId('DS-TYPE-006'), true);
		assert.equal(isSystemDesignRuleId('API-IDEM-002'), true);
		assert.equal(isSystemDesignRuleId('SEC-INJ-001'), false);
	});

	it('refuses present_plan once until a knowledge hit, then accepts', () => {
		const gate = new PlanKnowledgeGate();
		const first = gate.review();
		assert.equal(first.accept, false);
		assert.match(first.message ?? '', /best_practices/);
		const second = gate.review();
		assert.equal(second.accept, true);
		assert.ok(second.warnings?.length);
	});

	it('accepts immediately after best_practices or a design rule id', () => {
		const viaTool = new PlanKnowledgeGate();
		viaTool.noteBestPractices();
		assert.equal(viaTool.review().accept, true);

		const viaRule = new PlanKnowledgeGate();
		viaRule.noteRuleIds(['SEC-INJ-001', 'ARC-FAIL-001']);
		assert.equal(viaRule.review().accept, true);
	});
});
