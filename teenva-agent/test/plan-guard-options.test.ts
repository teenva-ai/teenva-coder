import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planModeBlockReason, terminalNeedsApproval } from '../src/plan-guard.ts';

describe('command checks', () => {
	const writes = [
		'find . -delete', 'find . -name "*.log" "-delete"', 'find . -fprint out.txt', 'find . -dele$x"te"', 'find . -delet{e,e}',
		'find . -exec rm {} \\;', 'find . -exec grep -l a {} + -exec rm {} +', 'find . -execdir sh -c "rm x" \\;', 'find . -exec git log + --output=x \\;',
		'git log --output=out.txt', 'git diff --output out.txt', 'git show --outpu=out.txt', 'git --no-pager log "--output=x"', 'git log --out$x"put=f"',
		'git -C log push', 'rg --pre ./run.sh a', 'bash run.sh -c ls',
	];
	for (const command of writes) {
		it(`Plan mode blocks: ${command}`, () => assert.ok(planModeBlockReason(command)));
		it(`CLI asks for: ${command}`, () => assert.equal(terminalNeedsApproval(command), true));
	}

	const reads = [
		'find . -name "*.ts" -not -path "*/node_modules/*"', 'find . -name "*.{ts,js}" -type f | grep src', 'find src -name "*.ts" -exec grep -l "a > b" {} +',
		'find . -exec cat {} \\;', 'rg --glob="*.{ts,js}" foo', 'rg -g "!dist" "\\$scope"', 'bash -c "ls -la"',
	];
	const gitReads = ['git log --oneline -5', 'git --no-pager diff HEAD~1 -- src/a.ts', 'git log --format="%h {x}"', 'git diff --output-indicator-new=+', 'git show HEAD@{1}'];
	for (const command of [...reads, ...gitReads]) {
		it(`Plan mode allows: ${command}`, () => assert.equal(planModeBlockReason(command), undefined));
	}
	for (const command of gitReads) {
		it(`CLI runs without asking: ${command}`, () => assert.equal(terminalNeedsApproval(command), false));
	}

	it('looks at every command of a line, also the hidden ones', () => {
		for (const command of ['npm test\nrm -rf x', 'npm test & rm -rf x', 'git log $(rm -rf x)', 'git log "`rm -rf x`"', "git status # don't\nrm -rf x"]) {
			assert.equal(terminalNeedsApproval(command), true, command);
			assert.ok(planModeBlockReason(command), command);
		}
		assert.equal(terminalNeedsApproval('git status && git log -3'), false);
	});
});
