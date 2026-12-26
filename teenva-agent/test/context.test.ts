import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assembleContext, buildRepoMap, globMatches, type ContextSource, type WorkspaceListing } from '../src/context.ts';
import { buildSystemPrompt } from '../src/prompt.ts';

const listing: WorkspaceListing = {
	directories: ['src', 'src/nested', 'docs', 'node_modules'],
	files: [
		'src/a.ts',
		'src/b.ts',
		'src/nested/c.ts',
		'docs/guide.md',
		'node_modules/left-pad/index.js',
		'package.json',
		'package-lock.json',
	],
	manifests: [{
		path: 'package.json',
		content: JSON.stringify({ name: 'demo', scripts: { test: 'node --test', build: 'tsc' } }),
	}],
	readme: 'Demo\n\nRun npm test.\n',
	agentsExcerpt: 'Use the edit tool.\n',
	lockfiles: ['package-lock.json'],
};

describe('repository map', () => {
	it('scans a nested tree, languages, scripts, and lockfiles without noise dirs or lockfile bodies', () => {
		const map = buildRepoMap({
			...listing,
			configKeys: ['DATABASE_URL', 'API_TOKEN'],
			architectureNotes: ['API layer owns HTTP; db owns persistence.'],
		});
		assert.match(map, /full scan/);
		assert.match(map, /src\/ — source/);
		assert.match(map, /docs\/ — documentation/);
		assert.match(map, /nested\//);
		assert.match(map, /c\.ts/);
		assert.doesNotMatch(map, /├── node_modules|└── node_modules|left-pad/);
		assert.match(map, /TypeScript: 3/);
		assert.match(map, /test: node --test/);
		assert.match(map, /Lockfiles \(names only\): package-lock\.json/);
		assert.doesNotMatch(map, /lockfile-body/);
		assert.match(map, /Run npm test/);
		assert.match(map, /Use the edit tool/);
		assert.match(map, /Architecture:/);
		assert.match(map, /API layer owns HTTP/);
		assert.match(map, /Config \/ env awareness:/);
		assert.match(map, /DATABASE_URL/);
	});
});

describe('rules and skills', () => {
	it('orders rules, keeps globs off the always list, and catalogs skills', () => {
		const sources: ContextSource[] = [
			{ path: 'AGENTS.md', content: 'Root agents file.', role: 'agents' },
			{ path: '.teenva/rules/plain.md', content: 'Always format with the project formatter.', role: 'project-rule' },
			{
				path: '.cursor/rules/db.mdc',
				content: '---\ndescription: Database edits\nglobs: src/db/**/*.ts\n---\nUse migrations.',
				role: 'project-rule',
			},
			{
				path: '.teenva/rules/review.md',
				content: '---\ndescription: When to review\napply: auto\n---\nReview the diff.',
				role: 'project-rule',
			},
			{
				path: '.teenva/skills/ship/SKILL.md',
				content: '---\nname: ship\ndescription: Ship a change\ndisable-model-invocation: true\n---\nRun the release steps.',
				role: 'skill',
			},
			{ path: '~/.teenva/rules.md', content: 'User rule.', role: 'user-rule' },
			{ path: 'packages/api/AGENTS.md', content: 'API subtree.', role: 'agents' },
		];
		const context = assembleContext({ ...listing, files: ['src/a.ts'] }, sources);
		assert.match(context.rules[0], /User rule/);
		assert.match(context.rules.map(rule => rule.slice(0, 40)).join('\n'), /plain\.md/);
		assert.match(context.rules.at(-1) ?? '', /Root agents file/);
		assert.equal(context.rules.some(rule => rule.includes('Use migrations')), false);
		assert.equal(context.globRules.some(rule => rule.globs[0] === 'src/db/**/*.ts' && rule.body.includes('Use migrations')), true);
		assert.equal(context.globRules.some(rule => rule.globs[0] === 'packages/api/**' && rule.body.includes('API subtree')), true);
		const review = context.skills.find(skill => skill.name === 'review');
		const ship = context.skills.find(skill => skill.name === 'ship');
		assert.equal(review?.userInvokedOnly, undefined);
		assert.equal(ship?.userInvokedOnly, true);
		const prompt = buildSystemPrompt({
			maxOutputTokens: 16_000,
			rules: context.rules,
			repoMap: context.repoMap,
			skillCatalog: '- review: When to review',
		});
		assert.match(prompt, /When two rules disagree, the later one wins/);
		assert.match(prompt, /# Repository/);
		assert.match(prompt, /review: When to review/);
	});

	it('follows Cursor, Teenva, and Claude rule files', () => {
		const sources: ContextSource[] = [
			{ path: '.cursorrules', content: 'Legacy cursor rule.', role: 'project-rule' },
			{
				path: '.cursor/rules/react.mdc',
				content: '---\ndescription: When editing React\nalwaysApply: false\n---\nPrefer functions.',
				role: 'project-rule',
			},
			{
				path: '.cursor/rules/ts.mdc',
				content: '---\nglobs: ["src/**/*.ts", "lib/**/*.ts"]\n---\nTyped.',
				role: 'project-rule',
			},
			{
				path: '.claude/rules/api.md',
				content: '---\ndescription: API\npaths:\n  - "src/api/**/*.ts"\n  - "lib/**/*.ts"\n---\nAPI development rules.',
				role: 'project-rule',
			},
			{
				path: '.claude/rules/style.md',
				content: '---\ndescription: Code style\n---\nUse the project formatter.',
				role: 'project-rule',
			},
			{ path: 'CLAUDE.md', content: 'Claude project instructions.', role: 'agents' },
			{ path: '.claude/CLAUDE.md', content: 'Claude config instructions.', role: 'agents' },
			{ path: 'packages/web/CLAUDE.md', content: 'Web subtree.', role: 'agents' },
			{ path: 'CLAUDE.local.md', content: 'Local claude notes.', role: 'agents' },
		];
		const context = assembleContext({ ...listing, files: ['src/a.ts'] }, sources);
		assert.match(context.rules.join('\n'), /Legacy cursor rule/);
		assert.match(context.rules.join('\n'), /Use the project formatter/);
		assert.match(context.rules.join('\n'), /Claude project instructions/);
		assert.match(context.rules.join('\n'), /Claude config instructions/);
		assert.match(context.rules.join('\n'), /Local claude notes/);
		assert.equal(context.rules.some(rule => rule.includes('API development rules')), false);
		assert.equal(context.rules.some(rule => rule.includes('Web subtree')), false);
		assert.equal(context.rules.some(rule => rule.includes('Prefer functions')), false);
		assert.equal(context.rules.some(rule => rule.includes('Typed.')), false);
		const api = context.globRules.find(rule => rule.source === '.claude/rules/api.md');
		assert.deepEqual(api?.globs, ['src/api/**/*.ts', 'lib/**/*.ts']);
		assert.match(api?.body ?? '', /API development rules/);
		assert.equal(context.globRules.some(rule => rule.globs[0] === 'packages/web/**' && rule.body.includes('Web subtree')), true);
		assert.equal(context.globRules.some(rule => rule.globs.join(',') === 'src/**/*.ts,lib/**/*.ts'), true);
		assert.equal(context.skills.some(skill => skill.name === 'react' && skill.userInvokedOnly !== true), true);
		assert.equal(context.skills.some(skill => skill.name === 'style'), false);
		assert.equal(globMatches('src/api/**/*.ts', 'src/api/handler.ts'), true);
		assert.equal(globMatches('src/frontend/**/*.tsx', 'src/api/handler.ts'), false);
	});

	it('leaves out an attached rule file, and keeps the AGENTS.md excerpt only without another copy', () => {
		const sources: ContextSource[] = [
			{ path: 'AGENTS.md', content: 'Root agents file.', role: 'agents' },
			{ path: 'CLAUDE.md', content: 'Root claude file.', role: 'agents' },
		];
		const own = assembleContext(listing, sources);
		assert.match(own.rules.join('\n'), /Root agents file/);
		assert.match(own.rules.join('\n'), /Root claude file/);
		assert.doesNotMatch(own.repoMap, /Use the edit tool/);

		const attached = assembleContext(listing, sources, new Set(['AGENTS.md']));
		assert.doesNotMatch(attached.rules.join('\n'), /Root agents file/);
		assert.match(attached.rules.join('\n'), /Root claude file/);
		assert.doesNotMatch(attached.repoMap, /Use the edit tool/);

		const onlyExcerpt = assembleContext(listing, []);
		assert.match(onlyExcerpt.repoMap, /read the file for the full rules[\s\S]*Use the edit tool/);
	});

	it('cuts the lowest-priority rules at the total cap and keeps the order', () => {
		const sources: ContextSource[] = [
			{ path: 'AGENTS.md', content: `agents-file ${'a'.repeat(3_500)}`, role: 'agents' },
			...[1, 2, 3, 4, 5].map((n): ContextSource => ({ path: `.teenva/rules/r${n}.md`, content: `rule-${n} ${'x'.repeat(3_500)} end-${n}`, role: 'project-rule' })),
		];
		const { rules } = assembleContext(listing, sources);
		const text = rules.join('\n');
		assert.ok(text.length < 16_200, `${text.length} chars`);
		assert.match(rules.at(-1) ?? '', /agents-file/);
		assert.doesNotMatch(text, /rule-1 /);
		assert.match(rules[0], /rule-2 [\s\S]*rule truncated/);
		assert.deepEqual([...text.matchAll(/end-(\d)/g)].map(match => match[1]), ['3', '4', '5']);
	});

	it('matches path globs and a bare extension', () => {
		assert.equal(globMatches('src/db/**/*.ts', 'src/db/migrations/a.ts'), true);
		assert.equal(globMatches('src/db/**/*.ts', 'src/web/a.ts'), false);
		assert.equal(globMatches('*.ts', 'src/a.ts'), true);
		assert.equal(globMatches('*.md', 'src/a.ts'), false);
	});
});
