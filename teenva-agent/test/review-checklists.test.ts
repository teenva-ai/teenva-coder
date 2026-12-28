import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { REVIEW_PROFILE_PROMPT, SECURITY_PROFILE_PROMPT, SYSTEM_PROMPT, UI_CONSISTENCY_PROFILE_PROMPT, buildSystemPrompt } from '../src/prompt.ts';
import {
	CHECKLIST_RENDER_CAP,
	REVIEW_CHECKLIST,
	REVIEW_DEFS,
	SECURITY_CHECKLIST,
	SECURITY_DEFS,
	SOLID_CHECKLIST,
	SOLID_DEFS,
	UI_CONSISTENCY_CHECKLIST,
	UI_CONSISTENCY_DEFS,
	checklistFromService,
	formatSecuritySkillChecks,
	formatSolidSkillChecks,
	packTitleById,
	renderChecklist,
	renderReviewChecklist,
	renderSecurityChecklist,
	renderSolidChecklist,
	renderUiConsistencyChecklist,
} from '../src/review-checklists.ts';
import { runAgent } from '../src/runtime.ts';
import type { ModelProfile, ModelRequest, ModelResponse } from '../src/types.ts';

const profile: ModelProfile = { id: 'any-model', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 };

describe('review checklists', () => {
	const all = [...SOLID_CHECKLIST, ...REVIEW_CHECKLIST, ...SECURITY_CHECKLIST, ...UI_CONSISTENCY_CHECKLIST];
	const allDefs = [...SOLID_DEFS, ...REVIEW_DEFS, ...SECURITY_DEFS, ...UI_CONSISTENCY_DEFS];

	it('keeps thin defs (id + rules, no hand-written check) and hydrates check from the pack', () => {
		for (const def of allDefs) {
			assert.match(def.id, /^[A-Z]{3}[0-9]{0,2}$/);
			assert.ok(def.rules.length > 0);
			assert.equal('check' in def, false);
		}
		for (const item of all) {
			assert.match(item.id, /^[A-Z]{3}[0-9]{0,2}$/);
			assert.ok(item.check.length > 20 && item.check.length <= 130, `${item.id} length ${item.check.length}`);
			const first = item.rules?.[0];
			assert.ok(first);
			const title = packTitleById(first);
			assert.ok(title, `${item.id} first rule ${first} missing from pack`);
			assert.ok(item.check === title || item.check.startsWith(title.slice(0, 100)), `${item.id} check should come from pack title`);
		}
		assert.ok(SOLID_CHECKLIST.length >= 8 && REVIEW_CHECKLIST.length >= 6);
		assert.ok(UI_CONSISTENCY_CHECKLIST.length >= 4);
		for (const letter of ['SRP', 'OCP', 'LSP', 'ISP', 'DIP']) {
			assert.ok(SOLID_CHECKLIST.some(item => item.id === letter), letter);
		}
		for (const letter of ['SPC', 'CLR', 'CLS']) {
			assert.ok(UI_CONSISTENCY_CHECKLIST.some(item => item.id === letter), letter);
		}
	});

	it('keeps ids unique across all lists', () => {
		const ids = all.map(item => item.id);
		assert.equal(new Set(ids).size, ids.length);
	});

	it('maps every security item to an OWASP Top 10:2025 category and a CWE', () => {
		const categories = new Set<string>();
		for (const item of SECURITY_CHECKLIST) {
			assert.match(item.owasp, /^A(0[1-9]|10) /);
			assert.match(item.cwe, /^CWE-\d+$/);
			categories.add(item.owasp.slice(0, 3));
		}
		// SSRF (SEC15) folded into A01:2025; A10 is not represented in this short list.
		assert.ok(categories.has('A01') && categories.has('A05') && categories.has('A03'));
		assert.equal(SECURITY_CHECKLIST.find(item => item.id === 'SEC05')?.owasp, 'A05 Injection');
		assert.equal(SECURITY_CHECKLIST.find(item => item.id === 'SEC15')?.owasp, 'A01 Broken Access Control');
		assert.ok(!SECURITY_CHECKLIST.some(item => /2021|SSRF$/.test(item.owasp)));
	});

	it('renders a compact block under the cap, one line per item', () => {
		for (const text of [renderReviewChecklist(), renderSolidChecklist(), renderSecurityChecklist(), renderUiConsistencyChecklist()]) {
			assert.ok(text.length <= CHECKLIST_RENDER_CAP);
		}
		assert.equal(renderSolidChecklist().split('\n').length, SOLID_CHECKLIST.length + 1);
		assert.equal(renderReviewChecklist().split('\n').length, REVIEW_CHECKLIST.length + 1);
		assert.equal(renderSecurityChecklist().split('\n').length, SECURITY_CHECKLIST.length + 1);
		assert.equal(renderUiConsistencyChecklist().split('\n').length, UI_CONSISTENCY_CHECKLIST.length + 1);
		assert.match(renderSecurityChecklist(), /OWASP Top 10:2025/);
		assert.match(renderSecurityChecklist(), /- SEC05 \[A05 Injection, CWE-89\]: /);
		assert.match(renderUiConsistencyChecklist(), /- SPC: /);
	});

	it('names the knowledge-pack rules behind every item, and those rules exist in the bundled pack', () => {
		const pack = path.resolve(import.meta.dirname, '../src/knowledge/pack.json');
		const known = existsSync(pack) ? new Set((JSON.parse(readFileSync(pack, 'utf8')) as { ids: string[] }).ids) : undefined;
		for (const item of all) {
			assert.ok(item.rules && item.rules.length > 0, `${item.id} has no rules`);
			for (const id of item.rules) {
				assert.match(id, /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/);
				if (known) {
					assert.ok(known.has(id), `${item.id} names ${id}, which is not in the bundled pack`);
				}
			}
		}
		assert.match(renderSecurityChecklist(), /- SEC05 \[A05 Injection, CWE-89\]: .*\(rules: SEC-INJ-001, SEC-INJ-002\)$/m);
	});

	it('drops rule ids a live service no longer has, and keeps the list whole', () => {
		const source = { get: (id: string) => (id === 'SEC-INJ-001' ? { id, title: 't', severity: 'block', level: 'must' } : undefined) };
		const live = checklistFromService(SECURITY_CHECKLIST, source);
		assert.equal(live.length, SECURITY_CHECKLIST.length);
		assert.deepEqual(live.find(item => item.id === 'SEC05')?.rules, ['SEC-INJ-001']);
		assert.deepEqual(live.find(item => item.id === 'SEC06')?.rules, []);
		assert.deepEqual(checklistFromService(SECURITY_CHECKLIST, undefined), [...SECURITY_CHECKLIST]);
	});

	it('drops whole items to honour a small cap', () => {
		const text = renderChecklist(SOLID_CHECKLIST, { title: 'T:', maxChars: 300 });
		assert.ok(text.length <= 300);
		assert.ok(text.split('\n').every(line => line === 'T:' || /^- [A-Z]+: .+\)$/.test(line)));
		assert.ok(text.split('\n').length < SOLID_CHECKLIST.length);
	});
});

describe('profile prompts', () => {
	it('add the checklist for review, security and ui-consistency children only', () => {
		const parent = buildSystemPrompt({ maxOutputTokens: 32_000, rules: [], skillCatalog: '', profile: 'parent' });
		assert.equal(parent, SYSTEM_PROMPT);
		const review = buildSystemPrompt({ maxOutputTokens: 32_000, rules: [], skillCatalog: '', profile: 'review' });
		assert.ok(review.includes(REVIEW_PROFILE_PROMPT));
		assert.match(review, /- SRP: /);
		const security = buildSystemPrompt({ maxOutputTokens: 32_000, rules: [], skillCatalog: '', profile: 'security' });
		assert.ok(security.includes(SECURITY_PROFILE_PROMPT));
		assert.match(security, /no generic advice/i);
		assert.match(security, /only issues you can point to in the code/i);
		const ui = buildSystemPrompt({ maxOutputTokens: 32_000, rules: [], skillCatalog: '', profile: 'ui-consistency' });
		assert.ok(ui.includes(UI_CONSISTENCY_PROFILE_PROMPT));
		assert.match(ui, /sibling components/i);
		assert.match(ui, /- CLR: /);
		assert.ok(REVIEW_PROFILE_PROMPT.length < 3100 && SECURITY_PROFILE_PROMPT.length < 3200);
		assert.ok(UI_CONSISTENCY_PROFILE_PROMPT.length < 2500);
	});

	it('runs a ui-consistency child with read-only tools and submit_review', async () => {
		const seen: ModelRequest[] = [];
		const workspace = new MemoryHost('/repo');
		await runAgent({
			profile,
			mode: 'agent',
			host: workspace,
			backoff: async () => {},
			userMessage: 'check spacing',
			model: {
				async complete(request): Promise<ModelResponse> {
					if (request.profile === 'parent') {
						const done = request.messages.some(message => message.role === 'tool' || message.role === 'user' && /Subagent/.test(String(message.content)));
						return done ? { text: 'ok' } : { toolCalls: [{ id: 't', name: 'task', input: { profile: 'ui-consistency', prompt: 'compare Button.tsx to siblings' } }] };
					}
					seen.push(request);
					return {
						toolCalls: [{
							id: 'sr',
							name: 'submit_review',
							input: { findings: [{ severity: 'medium', location: 'Button.tsx:12', finding: '[UI-TOK-002] hard-coded #ff0000; use --color-danger' }] },
						}],
					};
				},
			},
		});
		assert.equal(seen[0].profile, 'ui-consistency');
		assert.deepEqual(seen[0].tools.map(tool => tool.name).sort(), ['read_cached_output', 'read_files', 'search', 'submit_review']);
		assert.match(seen[0].system, /UI consistency review profile/);
	});

	it('runs a security child with read-only tools and returns the fixed findings table', async () => {
		const seen: ModelRequest[] = [];
		const workspace = new MemoryHost('/repo');
		const result = await runAgent({
			profile,
			mode: 'agent',
			host: workspace,
			backoff: async () => {},
			userMessage: 'audit',
			model: {
				async complete(request): Promise<ModelResponse> {
					if (request.profile === 'parent') {
						const done = request.messages.some(message => message.role === 'tool' || message.role === 'user' && /Subagent/.test(String(message.content)));
						return done ? { text: 'ok' } : { toolCalls: [{ id: 't', name: 'task', input: { profile: 'security', prompt: 'scan a.ts' } }] };
					}
					seen.push(request);
					return {
						toolCalls: [{
							id: 'sr',
							name: 'submit_review',
							input: { findings: [{ id: 'SEC05', severity: 'high', cwe: 'CWE-89', owasp: 'A05 Injection', location: 'a.ts:9', finding: 'query | built with +', fix: 'bind params' }] },
						}],
					};
				},
			},
		});
		assert.equal(seen[0].profile, 'security');
		assert.deepEqual(seen[0].tools.map(tool => tool.name).sort(), ['read_cached_output', 'read_files', 'search', 'submit_review']);
		assert.match(seen[0].system, /Security review profile/);
		const text = result.messages.map(message => String(message.content)).join('\n');
		assert.match(text, /\| Id \| Severity \| CWE \| OWASP \| Location \| Finding \| Fix \|/);
		assert.match(text, /\| SEC05 \| high \| CWE-89 \| A05 Injection \| a\.ts:9 \| query \/ built with \+ \| bind params \|/);
	});
});

const skillsRoot = path.resolve(import.meta.dirname, '../../extensions/teenva-agent/assets/prompts/skills');
const NEW_SKILLS = ['architecture-review', 'design-patterns', 'solid-review', 'refactor', 'security-review', 'perf'];
const BODY_LINE_CAP = 60;
/** These two name tools the editor always offers, so they need no fallback. */
const NO_FALLBACK = new Set(['refactor', 'design-patterns']);

describe('coding skills', () => {
	for (const name of NEW_SKILLS) {
		it(`${name} has valid frontmatter and a bounded body`, () => {
			const file = path.join(skillsRoot, name, 'SKILL.md');
			assert.ok(existsSync(file), file);
			const text = readFileSync(file, 'utf8');
			const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
			assert.ok(match, 'frontmatter');
			const meta = match[1];
			assert.match(meta, new RegExp(`^name: ${name}$`, 'm'));
			const description = /^description: (.+)$/m.exec(meta)?.[1] ?? '';
			assert.ok(description.length >= 60 && description.length <= 400, 'description length');
			assert.match(description, /\bLoad when\b/);
			const body = match[2].trim().split('\n');
			assert.ok(body.length <= BODY_LINE_CAP, `${name} body has ${body.length} lines`);
			if (NO_FALLBACK.has(name)) {
				assert.doesNotMatch(match[2], /if available|unavailable|`search`|`kind: symbols`/, 'names only editor tools');
				assert.match(match[2], /`grep_search`/);
			} else {
				assert.match(match[2], /unavailable|missing|if available/i, 'says how to proceed without best_practices or repo_intel');
			}
		});
	}

	it('solid-review and security-review Checks sections match the checklist module', () => {
		const solid = readFileSync(path.join(skillsRoot, 'solid-review/SKILL.md'), 'utf8');
		const security = readFileSync(path.join(skillsRoot, 'security-review/SKILL.md'), 'utf8');
		const solidSection = /^## Checks[\s\S]*?(?=\n## )/m.exec(solid)?.[0]?.trimEnd();
		const securitySection = /^## Checks[\s\S]*?(?=\n## )/m.exec(security)?.[0]?.trimEnd();
		assert.equal(solidSection, formatSolidSkillChecks());
		assert.equal(securitySection, formatSecuritySkillChecks());
		for (const item of SOLID_CHECKLIST) {
			assert.match(solid, new RegExp(`^- ${item.id}: `, 'm'), item.id);
		}
		for (const item of SECURITY_CHECKLIST) {
			assert.match(security, new RegExp(`^- ${item.id}: ${item.owasp.slice(0, 3)} .*${item.cwe}\\.`, 'm'), item.id);
			assert.ok(
				security.split('\n').some(line => line.startsWith(`- ${item.id}: `) && line.endsWith(`Rules: ${(item.rules ?? []).join(', ')}.`)),
				`${item.id} rules`,
			);
		}
	});

	it('tells the model to cite rule ids and to call best_practices, with an offline fallback', () => {
		const security = readFileSync(path.join(skillsRoot, 'security-review/SKILL.md'), 'utf8');
		assert.match(security, /best_practices` with `topic: security`/);
		assert.match(security, /rule ids are authoritative/i);
		assert.match(security, /unavailable, continue/i);
		assert.match(security, /starts with the rule id in brackets/);
		assert.match(readFileSync(path.join(skillsRoot, 'solid-review/SKILL.md'), 'utf8'), /cites the rule id/);
	});

	it('uses best_practices topics from the contract', () => {
		const expected: Record<string, string> = {
			'architecture-review': 'architecture',
			'design-patterns': 'design-patterns',
			'solid-review': 'solid',
			'security-review': 'security',
			perf: 'performance',
		};
		for (const [name, topic] of Object.entries(expected)) {
			assert.match(readFileSync(path.join(skillsRoot, name, 'SKILL.md'), 'utf8'), new RegExp(`best_practices\` (?:once )?with \`topic: ${topic}\``), name);
		}
		assert.doesNotMatch(readFileSync(path.join(skillsRoot, 'refactor/SKILL.md'), 'utf8'), /best_practices/);
	});

	it('are declared in the extension manifest', () => {
		const manifest = JSON.parse(readFileSync(path.resolve(skillsRoot, '../../../package.json'), 'utf8')) as { contributes: { chatSkills: { path: string }[] } };
		const paths = manifest.contributes.chatSkills.map(skill => skill.path);
		for (const name of NEW_SKILLS) {
			assert.ok(paths.includes(`./assets/prompts/skills/${name}/SKILL.md`), name);
		}
	});
});
