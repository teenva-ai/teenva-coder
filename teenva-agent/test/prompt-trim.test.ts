import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assembleContext, buildRepoMap, type ContextSource, type WorkspaceListing } from '../src/context.ts';
import { buildSystemPrompt } from '../src/prompt.ts';
import {
	classifyTask,
	compactRepoMap,
	compactSkillCatalog,
	COMPACT_MAP_CAP,
	promptTrimEnabled,
	queryTokens,
	TrimSessionMemo,
	trimContextForTask,
	trimRules,
} from '../src/prompt-trim.ts';
import { skillCatalog } from '../src/tools.ts';

/** A workspace about the size of a mid-sized app: 600 files, a long README, an AGENTS.md. */
function bigListing(over: Partial<WorkspaceListing> = {}): WorkspaceListing {
	const files: string[] = ['package.json', 'README.md', 'AGENTS.md', 'tsconfig.json'];
	for (let area = 0; area < 12; area++) {
		for (let mod = 0; mod < 10; mod++) {
			for (let file = 0; file < 5; file++) {
				files.push(`src/area${area}/mod${mod}/file${file}.ts`);
			}
		}
	}
	const readme = Array.from({ length: 60 }, (_, index) => `README line ${index}: some long explanatory text about the product and how to run it.`).join('\n');
	const directories = new Set<string>();
	for (const file of files) {
		const parts = file.split('/');
		for (let index = 1; index < parts.length; index++) {
			directories.add(parts.slice(0, index).join('/'));
		}
	}
	return {
		directories: [...directories],
		files,
		manifests: [{ path: 'package.json', content: JSON.stringify({ name: 'demo', scripts: { test: 'node --test', build: 'tsc' } }) }],
		readme,
		agentsExcerpt: Array.from({ length: 50 }, (_, index) => `Agents line ${index}`).join('\n'),
		lockfiles: ['package-lock.json'],
		configKeys: ['DATABASE_URL', 'API_TOKEN'],
		architectureNotes: ['API layer owns HTTP; db owns persistence.'],
		...over,
	};
}

const sources: ContextSource[] = [
	{ path: '.cursor/rules/style.md', content: `Use tabs for indentation.\n${'Prefer small functions and early returns. '.repeat(40)}\nNever use git commands.\nAlways run the linter before finish.\n`, role: 'project-rule' },
	{ path: '.cursor/rules/database.md', content: `Database access goes through the repository layer.\n${'Migrations live in db/migrations and are reviewed. '.repeat(30)}\nDo not write raw SQL in handlers.\n`, role: 'project-rule' },
	{ path: 'AGENTS.md', content: `# Agents\n${'Follow the contribution guide in docs. '.repeat(40)}\nYou must not edit generated files.\n`, role: 'agents' },
	{ path: '.cursor/skills/release/SKILL.md', content: '---\nname: release\ndescription: Cut a release. Bump the version, tag it, and publish the notes to every channel we support.\n---\nbody', role: 'skill' },
	{ path: '.cursor/skills/migrate-db/SKILL.md', content: '---\nname: migrate-db\ndescription: Write a database migration.\n---\nbody', role: 'skill' },
];

describe('classifyTask', () => {
	const small = [
		'fix the typo in src/area1/mod2/file3.ts',
		'The login button throws an error when the password is empty',
		'rename getUser to fetchUser',
		'this test is failing with undefined is not a function, please fix',
		'update the timeout in config.json to 30',
		'add a null check in src/util.ts:42',
	];
	for (const query of small) {
		it(`small: ${query}`, () => {
			assert.equal(classifyTask({ query }).size, 'small');
		});
	}

	const full = [
		['implement a new payment module with refunds', 'open-ended'],
		['build a dashboard page for the admin', 'open-ended'],
		['refactor the auth layer to use sessions', 'open-ended'],
		['explain how the codebase is organised', 'open-ended'],
		['fix the bug and also review the whole repository for similar issues', 'open-ended'],
		['hello', 'unsure'],
		['what does this do?', 'unsure'],
		['', 'empty-query'],
	] as const;
	for (const [query, reason] of full) {
		it(`full (${reason}): ${query || '(empty)'}`, () => {
			const result = classifyTask({ query });
			assert.equal(result.size, 'full');
			assert.equal(result.reason, reason);
		});
	}

	it('a long message is full even with a fix word', () => {
		assert.equal(classifyTask({ query: `fix this. ${'context '.repeat(100)}` }).reason, 'long-query');
	});

	it('a multi-part list is full', () => {
		const query = 'fix these:\n- a.ts crashes\n- b.ts crashes\n- c.ts crashes';
		assert.equal(classifyTask({ query }).reason, 'multi-part');
	});

	it('more than three named files is full', () => {
		assert.equal(classifyTask({ query: 'fix a.ts b.ts c.ts d.ts' }).reason, 'many-files');
	});

	it('a long session is full', () => {
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', historyLength: 8 }).reason, 'long-session');
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', historyLength: 2 }).size, 'small');
	});

	it('plan, ask and custom modes are full; agent and debug are classified by the message', () => {
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', modeName: 'plan' }).reason, 'mode');
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', modeName: 'Ask' }).reason, 'mode');
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', modeName: 'my-custom' }).reason, 'mode');
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', modeName: 'agent' }).size, 'small');
		assert.equal(classifyTask({ query: 'fix the typo in a.ts', modeName: 'debug' }).size, 'small');
	});
});

describe('switch', () => {
	it('is on by default and off for 0, off, false, no', () => {
		assert.equal(promptTrimEnabled({}), true);
		assert.equal(promptTrimEnabled({ TEENVA_PROMPT_TRIM: '1' }), true);
		for (const value of ['0', 'off', 'OFF', 'false', 'no']) {
			assert.equal(promptTrimEnabled({ TEENVA_PROMPT_TRIM: value }), false);
		}
	});
});

describe('compactRepoMap', () => {
	const ctx = assembleContext(bigListing(), sources);

	it('shrinks a large map a lot and keeps the useful sections', () => {
		const compact = compactRepoMap(ctx.repoMap);
		assert.ok(ctx.repoMap.length > 6_000, `fixture map is ${ctx.repoMap.length}`);
		assert.ok(compact.length <= COMPACT_MAP_CAP);
		assert.ok(compact.length < ctx.repoMap.length * 0.6, `${compact.length} vs ${ctx.repoMap.length}`);
		assert.match(compact, /Scanned \d+ files/);
		assert.match(compact, /Architecture:/);
		assert.match(compact, /Main languages/);
		assert.match(compact, /TypeScript: \d+/);
		assert.match(compact, /Lockfiles/);
		assert.match(compact, /Manifests:/);
		assert.match(compact, /list_dir, grep and read_file/);
		assert.doesNotMatch(compact, /README line 5/);
		assert.doesNotMatch(compact, /Agents line 5/);
	});

	it('keeps the PARTIAL SCAN warning', () => {
		const map = buildRepoMap(bigListing({ scan: { found: 20000, indexed: 12000, cap: 12000, truncated: true } }));
		assert.match(compactRepoMap(map), /PARTIAL SCAN/);
	});

	it('leaves a small map alone and survives an unknown shape', () => {
		assert.equal(compactRepoMap('short'), 'short');
		const odd = `no sections\n${'x'.repeat(10_000)}`;
		assert.ok(compactRepoMap(odd).length < odd.length);
		assert.match(compactRepoMap(odd), /list_dir and grep/);
	});

	it('is deterministic', () => {
		assert.equal(compactRepoMap(ctx.repoMap), compactRepoMap(ctx.repoMap));
	});
});

describe('trimRules', () => {
	const rules = assembleContext(bigListing(), sources).rules;

	it('leaves a small rule set unchanged', () => {
		assert.deepEqual(trimRules(['Source: a\n\nbe brief'], new Set()), ['Source: a\n\nbe brief']);
	});

	it('shortens large rules to a stub that keeps the source and every prohibition', () => {
		const trimmed = trimRules(rules, new Set());
		assert.equal(trimmed.length, rules.length);
		assert.ok(trimmed.join('').length < rules.join('').length * 0.5);
		const all = trimmed.join('\n');
		assert.match(all, /Source: \.cursor\/rules\/style\.md/);
		assert.match(all, /Never use git commands\./);
		assert.match(all, /Always run the linter/);
		assert.match(all, /Do not write raw SQL/);
		assert.match(all, /You must not edit generated files/);
		assert.match(all, /read \.cursor\/rules\/style\.md for the full rule/);
	});

	it('keeps the rule that matches the query whole and the order the same', () => {
		const trimmed = trimRules(rules, queryTokens('fix the database migrations handler'));
		const db = trimmed.find(rule => rule.includes('database.md'));
		assert.ok(db && db.includes('Migrations live in db/migrations'), 'matching rule is whole');
		const style = trimmed.find(rule => rule.includes('style.md'));
		assert.ok(style && style.includes('shortened for a small task'));
		assert.deepEqual(trimmed.map(rule => rule.match(/^Source: (.+)/)?.[1]), rules.map(rule => rule.match(/^Source: (.+)/)?.[1]));
	});
});

describe('compactSkillCatalog', () => {
	it('shortens each description to its first sentence', () => {
		const catalog = skillCatalog(assembleContext(bigListing(), sources).skills);
		const compact = compactSkillCatalog(catalog, new Set());
		assert.match(compact, /- release: Cut a release\./);
		assert.doesNotMatch(compact, /publish the notes/);
		assert.match(compact, /- migrate-db: Write a database migration\./);
	});

	it('lists the skills it hides by name when there are many', () => {
		const catalog = Array.from({ length: 30 }, (_, index) => `- skill-${index}: does thing for gadget${index}. More detail.`).join('\n');
		const compact = compactSkillCatalog(catalog, queryTokens('the gadget29 is broken'));
		assert.match(compact, /- skill-29:/);
		assert.match(compact, /Other skills \(names only/);
		assert.match(compact, /skill-25/);
		const shown = compact.split('\n').filter(line => line.startsWith('- ')).length;
		assert.equal(shown, 20);
	});
});

describe('TrimSessionMemo', () => {
	it('keeps the first small selection across small follow-ups', () => {
		const memo = new TrimSessionMemo();
		const first = memo.resolve('s1', classifyTask({ query: 'fix the typo in a.ts' }), 'fix the typo in a.ts');
		const second = memo.resolve('s1', classifyTask({ query: 'now fix b.ts too' }), 'now fix b.ts too');
		assert.equal(first.size, 'small');
		assert.equal(second.size, 'small');
		assert.equal(second.query, 'fix the typo in a.ts');
	});

	it('goes to full on one open-ended message and stays full', () => {
		const memo = new TrimSessionMemo();
		memo.resolve('s1', classifyTask({ query: 'fix the typo in a.ts' }), 'fix the typo in a.ts');
		assert.equal(memo.resolve('s1', classifyTask({ query: 'implement a new billing module' }), 'x').size, 'full');
		assert.equal(memo.resolve('s1', classifyTask({ query: 'fix the typo in a.ts' }), 'fix the typo in a.ts').size, 'full');
	});

	it('does not pin anything without a session key, and caps its size', () => {
		const memo = new TrimSessionMemo(2);
		assert.equal(memo.resolve(undefined, classifyTask({ query: 'fix a.ts' }), 'fix a.ts').size, 'small');
		memo.resolve('a', classifyTask({ query: 'fix a.ts' }), 'q');
		memo.resolve('b', classifyTask({ query: 'fix a.ts' }), 'q');
		memo.resolve('c', classifyTask({ query: 'fix a.ts' }), 'q');
		// 'a' was evicted, so it is decided fresh.
		assert.equal(memo.resolve('a', classifyTask({ query: 'implement x' }), 'implement x').reason, 'open-ended');
	});
});

describe('buildSystemPrompt with trim', () => {
	const ctx = assembleContext(bigListing(), sources);
	const base = {
		maxOutputTokens: 32_000,
		rules: ctx.rules,
		repoMap: ctx.repoMap,
		skillCatalog: skillCatalog(ctx.skills),
	};

	it('a small task gets a much shorter prompt than the full one, and the full one is unchanged without trim', () => {
		const full = buildSystemPrompt(base);
		const small = buildSystemPrompt({ ...base, trim: { query: 'fix the typo in src/area1/mod2/file3.ts' } });
		assert.ok(small.length < full.length * 0.6, `small ${small.length} vs full ${full.length}`);
		assert.equal(buildSystemPrompt({ ...base, trim: undefined }), full);
		// Fixed text before the trimmed blocks is byte-identical, so the prefix still caches.
		const prefix = full.slice(0, full.indexOf('# Rules'));
		assert.ok(small.startsWith(prefix));
	});

	it('an open-ended or unclear request keeps the full prompt', () => {
		const full = buildSystemPrompt(base);
		assert.equal(buildSystemPrompt({ ...base, trim: { query: 'implement a new payments module' } }), full);
		assert.equal(buildSystemPrompt({ ...base, trim: { query: 'hello' } }), full);
		assert.equal(buildSystemPrompt({ ...base, trim: { query: 'fix a.ts', historyLength: 20 } }), full);
	});

	it('the prompt is byte-identical between rounds of one task', () => {
		const trim = { query: 'fix the typo in src/area1/mod2/file3.ts' };
		assert.equal(buildSystemPrompt({ ...base, trim }), buildSystemPrompt({ ...base, trim: { ...trim } }));
	});

	it('keeps the safety text, the goal and the memories whole', () => {
		const small = buildSystemPrompt({ ...base, goal: '# Goal\nShip it', memories: 'user likes tabs', trim: { query: 'fix the typo in a.ts' } });
		assert.match(small, /Do not bypass a plan-mode block/);
		assert.match(small, /# Goal\nShip it/);
		assert.match(small, /user likes tabs/);
	});

	it('TEENVA_PROMPT_TRIM=0 sends the full prompt', () => {
		const previous = process.env.TEENVA_PROMPT_TRIM;
		process.env.TEENVA_PROMPT_TRIM = '0';
		try {
			assert.equal(buildSystemPrompt({ ...base, trim: { query: 'fix the typo in a.ts' } }), buildSystemPrompt(base));
		} finally {
			if (previous === undefined) {
				delete process.env.TEENVA_PROMPT_TRIM;
			} else {
				process.env.TEENVA_PROMPT_TRIM = previous;
			}
		}
	});
});

describe('trimContextForTask', () => {
	it('returns the same object for a full task', () => {
		const context = { rules: ['a'], repoMap: 'm', skillCatalog: '- x: y' };
		assert.equal(trimContextForTask(context, 'full', 'q'), context);
	});

	it('caps long memories with a pointer to the file', () => {
		const memories = Array.from({ length: 200 }, (_, index) => `- fact ${index} is a long remembered line`).join('\n');
		const out = trimContextForTask({ rules: [], skillCatalog: '', memories }, 'small', 'fix a.ts');
		assert.ok((out.memories?.length ?? 0) < 1_700);
		assert.match(out.memories ?? '', /\.teenva\/memories\.md/);
	});
});
