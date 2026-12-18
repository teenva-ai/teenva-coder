import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createKnowledgeService } from '../src/knowledge/service.ts';
import type { LayerSource } from '../src/knowledge/layers.ts';

const STACK = { languages: ['typescript'], frameworks: [], domains: ['web'] };

function json(layer: 'user' | 'project', file: string, value: unknown): LayerSource {
	return { layer, file, text: JSON.stringify(value) };
}

const NEW_RULE = {
	id: 'PRJ-API-001',
	title: 'Wrap frobnication in the house retry helper',
	rule: 'Every call that frobnicates widgets must go through retryWithBackoff() from src/net/retry.ts; never call the raw client.',
	level: 'must',
	severity: 'warn',
	concern: 'team.frobnication',
	triggers: ['frobnicate widgets', 'frobnication retry'],
	topics: ['api'],
};

describe('knowledge layers', () => {
	it('a project rule is found by its own trigger phrase and counted in the status', () => {
		const svc = createKnowledgeService();
		const before = svc.status().activeRules;
		svc.setLayerSources([json('project', '.teenva/knowledge/rules.json', { rules: [NEW_RULE] })]);
		const res = svc.queryLocal({ query: 'how do I frobnicate widgets safely', mode: 'push', stack: STACK });
		assert.ok(res.rules.some(r => r.id === 'PRJ-API-001'), res.text);
		assert.match(res.text, /\[PRJ-API-001\] MUST \(warn\):/);
		const status = svc.status();
		assert.equal(status.activeRules, before + 1);
		assert.equal(status.layers.project, 1);
		assert.deepEqual(status.problems, []);
		assert.equal(svc.get('PRJ-API-001')?.concern, 'team.frobnication');
	});

	it('disable removes a rule from results and from the active count', () => {
		const svc = createKnowledgeService();
		const q = { query: 'composition root dependency injection service locator', mode: 'pull' as const, stack: STACK };
		const base = svc.queryLocal(q);
		const target = base.rules[0];
		assert.ok(target, 'the baseline finds a rule');
		const count = svc.status().activeRules;
		svc.setLayerSources([json('user', '~/.teenva/knowledge/mine.json', { disable: [target.id] })]);
		const after = svc.queryLocal(q);
		assert.ok(!after.rules.some(r => r.id === target.id));
		assert.equal(svc.status().activeRules, count - 1);
		assert.ok(!svc.digest(STACK, 700).ruleIds.includes(target.id));
	});

	it('override changes level, severity and the rendered line', () => {
		const svc = createKnowledgeService();
		const q = { query: 'composition root dependency injection service locator', mode: 'pull' as const, stack: STACK };
		const target = svc.queryLocal(q).rules[0];
		svc.setLayerSources([json('project', 'p.json', { override: { [target.id]: { level: 'may', severity: 'hint' } } })]);
		const after = svc.queryLocal(q);
		const hit = after.rules.find(r => r.id === target.id);
		assert.ok(hit);
		assert.equal(hit.level, 'may');
		assert.equal(hit.severity, 'hint');
		assert.match(after.text, new RegExp(`\\[${target.id}\\] MAY \\(hint\\):`));
	});

	it('disabling or downgrading a security block rule is honoured and reported as a notice', () => {
		const svc = createKnowledgeService();
		svc.setLayerSources([json('project', 'p.json', { disable: ['SEC-INJ-001'] })]);
		const res = svc.queryLocal({ query: 'sql injection query string concatenation', mode: 'pull', stack: STACK });
		assert.ok(!res.rules.some(r => r.id === 'SEC-INJ-001'));
		assert.ok(svc.status().problems.some(p => p.startsWith('notice:') && p.includes('SEC-INJ-001')), JSON.stringify(svc.status().problems));
		svc.setLayerSources([json('project', 'p.json', { override: { 'SEC-INJ-001': { severity: 'hint' } } })]);
		assert.ok(svc.status().problems.some(p => p.startsWith('notice:') && p.includes('SEC-INJ-001')));
	});

	it('an added rule with the concern of a built-in rule replaces it', () => {
		const svc = createKnowledgeService();
		const concern = svc.get('SEC-INJ-001')!.concern;
		svc.setLayerSources([json('project', 'p.json', {
			rules: [{ ...NEW_RULE, id: 'PRJ-SQL-001', concern, triggers: ['sql injection'], rule: 'Use the generated query builder in src/db/query.ts for every SQL statement; raw SQL needs review.' }],
		})]);
		const res = svc.queryLocal({ query: 'sql injection', mode: 'pull', stack: STACK });
		assert.ok(res.rules.some(r => r.id === 'PRJ-SQL-001'), res.text);
		assert.ok(!res.rules.some(r => r.id === 'SEC-INJ-001'), 'the replaced rule is gone');
	});

	it('project beats user when both override the same rule', () => {
		const svc = createKnowledgeService();
		const q = { query: 'composition root dependency injection service locator', mode: 'pull' as const, stack: STACK };
		const id = svc.queryLocal(q).rules[0].id;
		svc.setLayerSources([
			json('project', 'p.json', { override: { [id]: { level: 'may' } } }),
			json('user', 'u.json', { override: { [id]: { level: 'must', severity: 'block' } } }),
		]);
		const hit = svc.queryLocal(q).rules.find(r => r.id === id);
		assert.equal(hit?.level, 'may');
		assert.equal(hit?.severity, 'block');
	});

	it('bad files and bad rules are reported, never thrown, and good ones still apply', () => {
		const svc = createKnowledgeService();
		svc.setLayerSources([
			{ layer: 'project', file: 'broken.json', text: '{ not json' },
			{ layer: 'project', file: 'rules.yaml', text: 'rules:\n  - id: X' },
			json('project', 'bad-rule.json', { rules: [{ id: 'nope', rule: 'short' }, { ...NEW_RULE, id: 'PRJ-API-002', level: 'loud' }] }),
			json('user', 'good.json', { rules: [NEW_RULE] }),
		]);
		const status = svc.status();
		assert.equal(status.layers.user, 1);
		assert.ok(status.problems.length >= 4, JSON.stringify(status.problems));
		assert.ok(status.problems.some(p => p.includes('broken.json')));
		assert.ok(status.problems.some(p => p.includes('rules.yaml') && /YAML/.test(p)));
		assert.ok(svc.queryLocal({ query: 'frobnicate widgets', mode: 'push', stack: STACK }).rules.some(r => r.id === 'PRJ-API-001'));
	});

	it('uses the host YAML parser when one is given', () => {
		const svc = createKnowledgeService({ yaml: () => ({ rules: [NEW_RULE] }) });
		svc.setLayerSources([{ layer: 'project', file: 'rules.yaml', text: 'ignored: by the fake parser' }]);
		assert.equal(svc.status().layers.project, 1);
	});

	it('a layer that changes nothing leaves the digest identical (pools are rebuilt the same way)', () => {
		const svc = createKnowledgeService();
		const before = svc.digest(STACK, 700);
		svc.setLayerSources([json('project', 'p.json', { disable: ['ZZZ-NONE-001'] })]);
		const after = svc.digest(STACK, 700);
		assert.deepEqual(after.ruleIds, before.ruleIds);
		assert.equal(after.text, before.text);
	});

	it('removing the layer files restores the pack', () => {
		const svc = createKnowledgeService();
		const count = svc.status().activeRules;
		svc.setLayerSources([json('project', 'p.json', { rules: [NEW_RULE] })]);
		assert.equal(svc.status().activeRules, count + 1);
		svc.setLayerSources([]);
		assert.equal(svc.status().activeRules, count);
		assert.equal(svc.status().layers.project, undefined);
	});

	it('reloadLayers reads the provider and survives a failing one', async () => {
		const svc = createKnowledgeService();
		let fail = false;
		svc.setLayerProvider(() => {
			if (fail) {
				throw new Error('disk gone');
			}
			return [json('project', 'p.json', { rules: [NEW_RULE] })];
		});
		await svc.reloadLayers();
		assert.equal(svc.status().layers.project, 1);
		fail = true;
		await svc.reloadLayers();
		assert.equal(svc.status().layers.project, 1, 'the last good layers stay');
		assert.ok(svc.status().problems.some(p => p.includes('disk gone')));
	});
});
