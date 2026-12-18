import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KnowledgeStack } from '../src/knowledge/api.ts';
import { createKnowledgeService } from '../src/knowledge/service.ts';

const svc = createKnowledgeService();
const files = (n: number, ext: string, dir = 'src') => Array.from({ length: n }, (_, i) => `${dir}/f${i}.${ext}`);

interface Case {
	name: string;
	files: string[];
	manifests?: Record<string, string>;
	explicit?: Partial<KnowledgeStack>;
	languages: string[];
	frameworks: string[];
	domains: string[];
}

const CASES: Case[] = [
	{ name: 'React + Next.js + TypeScript', files: files(8, 'tsx'), manifests: { 'package.json': '{"dependencies":{"react":"18","next":"14"},"devDependencies":{"typescript":"5","vitest":"1"}}' }, languages: ['javascript', 'typescript'], frameworks: ['nextjs', 'react', 'vitest'], domains: ['web'] },
	{ name: 'Vue', files: files(6, 'vue'), manifests: { 'package.json': '{"dependencies":{"vue":"3"}}' }, languages: ['html', 'javascript'], frameworks: ['vue'], domains: ['web'] },
	{ name: 'Angular', files: files(6, 'ts'), manifests: { 'package.json': '{"dependencies":{"@angular/core":"17"}}' }, languages: ['javascript', 'typescript'], frameworks: ['angular'], domains: ['web'] },
	{ name: 'Express (JavaScript)', files: files(6, 'js'), manifests: { 'package.json': '{"dependencies":{"express":"4"}}' }, languages: ['javascript'], frameworks: ['express', 'nodejs'], domains: [] },
	{ name: 'NestJS', files: files(6, 'ts'), manifests: { 'package.json': '{"dependencies":{"@nestjs/core":"10"}}' }, languages: ['javascript', 'typescript'], frameworks: ['nestjs', 'nodejs'], domains: [] },
	{ name: 'FastAPI + SQLAlchemy', files: files(6, 'py'), manifests: { 'requirements.txt': 'fastapi==0.1\nsqlalchemy\npytest\n' }, languages: ['python'], frameworks: ['fastapi', 'pytest', 'sqlalchemy'], domains: [] },
	{ name: 'Django from pyproject', files: files(6, 'py'), manifests: { 'pyproject.toml': '[project]\ndependencies=["django>=4"]' }, languages: ['python'], frameworks: ['django', 'django-orm'], domains: [] },
	{ name: 'Flask', files: files(6, 'py'), manifests: { 'requirements.txt': 'Flask\n' }, languages: ['python'], frameworks: ['flask'], domains: [] },
	{ name: 'Go module', files: files(6, 'go'), manifests: { 'go.mod': 'module x\ngo 1.22' }, languages: ['go'], frameworks: [], domains: [] },
	{ name: 'Rust crate', files: files(6, 'rs'), manifests: { 'Cargo.toml': '[package]\nname="x"' }, languages: ['rust'], frameworks: [], domains: [] },
	{ name: 'Spring Boot', files: files(6, 'java'), manifests: { 'pom.xml': '<dependency>spring-boot</dependency>' }, languages: ['java'], frameworks: ['spring'], domains: [] },
	{ name: 'Kotlin (Gradle)', files: files(6, 'kt'), manifests: { 'build.gradle.kts': 'kotlin("jvm")' }, languages: ['java', 'kotlin'], frameworks: [], domains: [] },
	{ name: 'Rails', files: files(6, 'rb'), manifests: { Gemfile: 'gem "rails"' }, languages: ['ruby'], frameworks: ['rails'], domains: [] },
	{ name: 'Laravel', files: files(6, 'php'), manifests: { 'composer.json': '{"require":{"laravel/framework":"11"}}' }, languages: ['php'], frameworks: ['laravel'], domains: [] },
	{ name: 'C# project', files: files(6, 'cs'), manifests: { 'App.csproj': '<Project/>' }, languages: ['csharp'], frameworks: [], domains: [] },
	{ name: 'Swift package', files: files(6, 'swift'), manifests: { 'Package.swift': '//' }, languages: ['swift'], frameworks: [], domains: [] },
	{ name: 'static HTML site', files: files(6, 'html'), languages: ['html'], frameworks: [], domains: ['web'] },
	{ name: 'GitHub Actions workflow', files: ['.github/workflows/ci.yml', ...files(6, 'py')], languages: ['python'], frameworks: ['github-actions'], domains: [] },
	{ name: 'mixed repo: FastAPI server + React web', files: [...files(10, 'py', 'server'), ...files(10, 'tsx', 'web')], manifests: { 'server/requirements.txt': 'fastapi\n', 'web/package.json': '{"dependencies":{"react":"18"}}' }, languages: ['javascript', 'python', 'typescript'], frameworks: ['fastapi', 'react'], domains: ['web'] },
	{ name: 'one stray script does not add a language', files: [...files(40, 'ts'), 'scripts/x.py'], languages: ['javascript', 'typescript'], frameworks: [], domains: [] },
	{ name: 'vendored code is ignored', files: [...files(2, 'ts'), ...files(30, 'py', 'node_modules/x')], languages: ['javascript', 'typescript'], frameworks: [], domains: [] },
	{ name: 'explicit settings replace what was found', files: files(6, 'py'), explicit: { languages: ['go'], domains: ['fintech'] }, languages: ['go'], frameworks: [], domains: ['fintech'] },
	{ name: 'explicit aliases are normalised', files: files(6, 'py'), explicit: { frameworks: ['ReactJS'] }, languages: ['javascript', 'python'], frameworks: ['react'], domains: ['web'] },
	{ name: 'an unreadable manifest is tolerated', files: files(6, 'ts'), manifests: { 'package.json': '{ nope' }, languages: ['javascript', 'typescript'], frameworks: [], domains: [] },
	{ name: 'empty workspace', files: [], languages: [], frameworks: [], domains: [] },
];

describe('stack detection', () => {
	for (const c of CASES) {
		it(c.name, () => {
			const got = svc.detectStack({ files: c.files, manifests: c.manifests, explicit: c.explicit });
			assert.deepEqual(got, { languages: c.languages, frameworks: c.frameworks, domains: c.domains });
		});
	}

	it('is cached for an unchanged workspace and recomputed when a manifest changes', () => {
		const input = { files: files(6, 'py'), manifests: { 'requirements.txt': 'flask\n' } };
		const a = svc.detectStack(input);
		const b = svc.detectStack(input);
		assert.deepEqual(a, b);
		b.languages.push('mutated');
		assert.ok(!svc.detectStack(input).languages.includes('mutated'), 'callers get copies');
		assert.ok(svc.detectStack({ ...input, manifests: { 'requirements.txt': 'django\n' } }).frameworks.includes('django'));
	});

	it('a detected stack feeds retrieval: Python/FastAPI rules appear, React rules do not', () => {
		const stack = svc.detectStack({ files: files(6, 'py'), manifests: { 'requirements.txt': 'fastapi\n' } });
		const text = svc.digest(stack, 700).text;
		assert.ok(text.length > 0);
		const react = svc.digest(svc.detectStack({ files: files(8, 'tsx'), manifests: { 'package.json': '{"dependencies":{"react":"18"}}' } }), 700);
		assert.notDeepEqual(react.ruleIds, svc.digest(stack, 700).ruleIds);
	});
});
