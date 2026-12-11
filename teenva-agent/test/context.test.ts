import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assembleContext, buildRepoMap, globMatches, type ContextSource, type WorkspaceListing } from '../src/context.ts';
import { buildSystemPrompt } from '../src/prompt.ts';

const listing: WorkspaceListing = {
	directories: ['src', 'docs', 'node_modules'],
	files: ['src/a.ts', 'src/b.ts', 'docs/guide.md', 'node_modules/left-pad/index.js', 'package-lock.json'],
	manifests: [{
		path: 'package.json',
		content: JSON.stringify({ name: 'demo', scripts: { test: 'node --test', build: 'tsc' } }),
	}],
	readme: 'Demo\n\nRun npm test.\n',
	agentsExcerpt: 'Use the edit tool.\n',
	lockfiles: ['package-lock.json'],
};

describe('repository map', () => {
	it('names folders, languages, scripts, and lockfiles without their bodies', () => {
		const map = buildRepoMap(listing);
		assert.match(map, /src\/ — source/);
		assert.match(map, /docs\/ — documentation/);
		assert.doesNotMatch(map, /node_modules/);
		assert.match(map, /TypeScript: 2/);
		assert.match(map, /test: node --test/);
		assert.match(map, /Lockfiles \(names only\): package-lock\.json/);
		assert.doesNotMatch(map, /lockfile-body/);
		assert.match(map, /Run npm test/);
		assert.match(map, /Use the edit tool/);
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

	it('matches path globs and a bare extension', () => {
		assert.equal(globMatches('src/db/**/*.ts', 'src/db/migrations/a.ts'), true);
		assert.equal(globMatches('src/db/**/*.ts', 'src/web/a.ts'), false);
		assert.equal(globMatches('*.ts', 'src/a.ts'), true);
		assert.equal(globMatches('*.md', 'src/a.ts'), false);
	});
});
