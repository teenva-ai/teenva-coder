/**
 * The real-repo corpus and question set used by the retrieval ablation (`retrieval-ablation.test.ts`)
 * and by the backend harness (`backend/tests/test_code_index_eval.py` reads the same JSON).
 *
 * Read-only: files are read from the repos, never written. Nothing here imports the code index.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const REAL_QUESTIONS_PATH = path.join(import.meta.dirname, 'fixtures/where-is/questions-real.json');

export type QueryClassLabel = 'identifier' | 'path' | 'error' | 'usage' | 'concept';

export const QUERY_CLASSES: readonly QueryClassLabel[] = ['identifier', 'path', 'error', 'usage', 'concept'];

export interface RepoSpec {
	root: string;
	include: string[];
	exclude: string[];
	extensions: string[];
	language: string;
}

export interface RealQuestion {
	id: string;
	repo: string;
	class: QueryClassLabel;
	query: string;
	path: string;
	symbol?: string;
	alsoPaths?: string[];
	/** A literal that must appear in the expected file. Checked by the grounding test. */
	evidence: string;
	note?: string;
	/** 'train' (default when missing): weights were tuned on it. 'holdout': written afterwards, never tuned on. */
	split?: 'train' | 'holdout';
}

export const QUESTION_SPLITS: readonly string[] = ['train', 'holdout'];

/** The split of a question; a missing field means train. */
export function splitOf(question: { split?: string }): string {
	return question.split ?? 'train';
}

/** Repos scored by default: those with train questions. Holdout-only repos (web, py2) are scored only when named. */
export function defaultRepoNames(set: RealQuestionSet): string[] {
	return Object.keys(set.repos).filter(name => set.questions.some(question => question.repo === name && splitOf(question) === 'train'));
}

export interface RealQuestionSet {
	repos: Record<string, RepoSpec>;
	questions: RealQuestion[];
}

export interface CorpusFile {
	/** Path relative to the repo root, forward slashes. */
	path: string;
	content: string;
}

const MAX_FILE_BYTES = 1_000_000;

export function loadRealQuestionSet(file = REAL_QUESTIONS_PATH): RealQuestionSet {
	const parsed = JSON.parse(readFileSync(file, 'utf8')) as RealQuestionSet;
	if (!parsed || typeof parsed !== 'object' || !parsed.repos || !Array.isArray(parsed.questions)) {
		throw new Error(`${file} is not a real question set (needs repos and questions)`);
	}
	// `TEENVA_RETRIEVAL_REPO_ROOTS=editor=/dir,backend=/dir` scores a frozen copy of the repos instead of the live ones.
	for (const item of (process.env.TEENVA_RETRIEVAL_REPO_ROOTS || '').split(',')) {
		const [name, root] = item.split('=');
		if (name && root && parsed.repos[name.trim()]) {
			parsed.repos[name.trim()].root = root.trim();
		}
	}
	return parsed;
}

export function repoAvailable(spec: RepoSpec): boolean {
	return spec.include.every(dir => existsSync(path.join(spec.root, dir)));
}

/** Every indexable file of a repo, in a stable order. */
export function collectCorpus(spec: RepoSpec): CorpusFile[] {
	const out: CorpusFile[] = [];
	const excluded = (rel: string): boolean => spec.exclude.some(item => rel === item || rel.startsWith(`${item}/`) || rel.split('/').includes(item));
	const walk = (dirRel: string): void => {
		const entries = readdirSync(path.join(spec.root, dirRel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const rel = `${dirRel}/${entry.name}`;
			if (excluded(rel)) {
				continue;
			}
			if (entry.isDirectory()) {
				walk(rel);
				continue;
			}
			if (!entry.isFile() || !spec.extensions.some(ext => entry.name.endsWith(ext))) {
				continue;
			}
			const full = path.join(spec.root, rel);
			if (statSync(full).size > MAX_FILE_BYTES) {
				continue;
			}
			const content = readFileSync(full, 'utf8');
			if (content.includes('\u0000')) {
				continue;
			}
			out.push({ path: rel, content });
		}
	};
	for (const dir of spec.include) {
		if (existsSync(path.join(spec.root, dir))) {
			walk(dir);
		}
	}
	return out;
}

/** Problems with the ground truth: missing paths, evidence not in the expected file, bad class labels. Empty when sound. */
export function groundingProblems(set: RealQuestionSet): string[] {
	const problems: string[] = [];
	const seen = new Set<string>();
	for (const question of set.questions) {
		if (seen.has(question.id)) {
			problems.push(`${question.id}: duplicate id`);
		}
		seen.add(question.id);
		if (!QUERY_CLASSES.includes(question.class)) {
			problems.push(`${question.id}: unknown class ${question.class}`);
		}
		if (!QUESTION_SPLITS.includes(splitOf(question))) {
			problems.push(`${question.id}: unknown split ${question.split}`);
		}
		const spec = set.repos[question.repo];
		if (!spec) {
			problems.push(`${question.id}: unknown repo ${question.repo}`);
			continue;
		}
		if (!repoAvailable(spec)) {
			continue;
		}
		for (const rel of [question.path, ...(question.alsoPaths ?? [])]) {
			const full = path.join(spec.root, rel);
			if (!existsSync(full)) {
				problems.push(`${question.id}: ${rel} does not exist`);
			}
		}
		const primary = path.join(spec.root, question.path);
		if (existsSync(primary)) {
			const text = readFileSync(primary, 'utf8');
			if (!text.includes(question.evidence)) {
				problems.push(`${question.id}: ${question.path} does not contain evidence ${JSON.stringify(question.evidence)}`);
			}
			if (question.symbol && !text.includes(question.symbol)) {
				problems.push(`${question.id}: ${question.path} does not mention symbol ${question.symbol}`);
			}
		}
	}
	return problems;
}
