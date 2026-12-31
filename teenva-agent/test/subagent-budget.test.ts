import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BROAD_ANALYSIS_STEPS, broadAnalysisNudge, isBroadAnalysis } from '../src/request-kind.ts';
import { DELEGATION_NOTE } from '../src/working-style.ts';
import {
	isResearchSubagent,
	isResearchSubagentCall,
	researchSubagentBlock,
	SubagentBudget,
	subagentKind,
} from '../src/subagent-budget.ts';

describe('subagent budget', () => {
	it('treats runSubagent without a name as research, and a named agent as other', () => {
		assert.equal(isResearchSubagent('child', undefined), true);
		assert.equal(isResearchSubagent('child', 'Agent'), true);
		assert.equal(isResearchSubagent('child', 'Plan'), true);
		assert.equal(subagentKind('child', 'reviewer'), 'other');
		assert.equal(subagentKind('child', 'search'), 'other');
		assert.equal(subagentKind(undefined, 'Agent'), undefined);
		assert.equal(isResearchSubagentCall('runSubagent', '{"prompt":"look"}'), true);
		assert.equal(isResearchSubagentCall('runSubagent', '{"prompt":"look","agentName":"reviewer"}'), false);
	});

	it('asks one step early, closes tools at the limit, and builds a fallback', () => {
		let now = 1_000;
		const budget = new SubagentBudget('research', () => now);
		for (let step = 0; step < 7; step++) {
			budget.noteStep();
		}
		assert.equal(budget.shouldAskToAnswer(), true);
		assert.match(budget.markAsked(), /findings with the paths/);
		budget.noteStep();
		budget.noteTools([{ name: 'read_file', args: '{"path":"src/app.ts"}' }]);
		assert.equal(budget.toolsClosed(), true);
		assert.match(budget.fallbackAnswer(), /src\/app\.ts/);
		assert.match(budget.fallbackAnswer(), /Not checked/);
	});

	it('leaves queue wait out of the time limit', () => {
		let now = 0;
		const budget = new SubagentBudget('research', () => now);
		now = 4 * 60 * 1000 + 10;
		budget.noteQueueWait(20);
		assert.equal(budget.activeMs() < 4 * 60 * 1000, true);
		assert.equal(budget.atLimit(), false);
		now += 30;
		assert.equal(budget.atLimit(), true);
	});

	it('shortens a long research answer and leaves a named agent alone', () => {
		const research = new SubagentBudget('research');
		const other = new SubagentBudget('other');
		const long = 'finding '.repeat(800);
		assert.ok(research.shorten(long).length < long.length);
		assert.match(research.shorten(long), /Answer shortened/);
		assert.equal(other.shorten(long), long);
		assert.equal(other.limits.steps, 25);
		assert.equal(research.limits.steps, 8);
		assert.equal(research.limits.toolCalls, 25);
	});

	it('stops the fifth research subagent and allows a named one', () => {
		assert.equal(researchSubagentBlock(3), undefined);
		assert.match(researchSubagentBlock(4) ?? '', /already started 4/);
		assert.equal(isResearchSubagentCall('runSubagent', '{"agentName":"skill-writer"}'), false);
	});
});

describe('broad analysis', () => {
	it('recognizes analysis requests, including misspellings, and skips ordinary coding', () => {
		assert.equal(isBroadAnalysis('analize the architecture of this project'), true);
		assert.equal(isBroadAnalysis('write a report on how the codebase works'), true);
		assert.equal(isBroadAnalysis('fix the login bug in auth.ts'), false);
		assert.equal(isBroadAnalysis('add a button'), false);
		assert.equal(BROAD_ANALYSIS_STEPS, 15);
		const ask = { message: 'analyze the architecture', steps: 15, alreadyAsked: false, autopilot: false, callingTools: true };
		assert.match(broadAnalysisNudge(ask) ?? '', /Finish now/);
		assert.equal(broadAnalysisNudge({ ...ask, alreadyAsked: true }), undefined);
		assert.equal(broadAnalysisNudge({ ...ask, autopilot: true }), undefined);
		assert.equal(broadAnalysisNudge({ ...ask, message: 'fix the login bug' }), undefined);
	});

	it('lets independent subagents run, without a server number', () => {
		assert.match(DELEGATION_NOTE, /Independent questions may run as separate subagents/);
		assert.doesNotMatch(DELEGATION_NOTE, /\b4\b/);
	});
});
