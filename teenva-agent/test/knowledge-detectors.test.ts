import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { KnowledgeDetector } from '../src/knowledge/api.ts';
import { DetectorSession, detectorSelects, fixtureProblems, formatFindings, globMatch, scanFile, scanText } from '../src/knowledge/detectors/run.ts';
import { SQL_DETECTOR } from './knowledge-fakes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The full pack of the backend checkout next to this repository (with the fixtures). Absent in a lone checkout. */
const BACKEND_PACK = path.resolve(here, '..', '..', '..', 'teenvaai-ai-web', 'backend', 'tnv', 'data', 'knowledge', 'pack.json');

function packDetectors(): KnowledgeDetector[] | undefined {
	if (!existsSync(BACKEND_PACK)) {
		return undefined;
	}
	return (JSON.parse(readFileSync(BACKEND_PACK, 'utf8')) as { detectors: { items: KnowledgeDetector[] } }).detectors.items;
}

const REAL = packDetectors();

describe('detector runner', () => {
	it('matches globs like the Python engine', () => {
		assert.equal(globMatch('**/*.py', 'a.py'), true);
		assert.equal(globMatch('**/*.py', 'src/deep/a.py'), true);
		assert.equal(globMatch('**/*.py', 'src/a.pyc'), false);
		assert.equal(globMatch('src/*.ts', 'src/a/b.ts'), false);
		assert.equal(globMatch('src/**', 'src/a/b.ts'), true);
		assert.equal(globMatch('**/.github/workflows/*.yml', '.github/workflows/ci.yml'), true);
		assert.equal(globMatch('**/test_?.py', 'x/test_a.py'), true);
		assert.equal(globMatch('**/*.py', './src\\a.py'), true, 'paths are normalised');
	});

	it('finds the f-string SQL, skips comments and docstrings, and honours exclude globs', () => {
		const code = 'import db\ncur.execute(f"SELECT * FROM t WHERE id = {x}")\n';
		assert.deepEqual(scanFile([SQL_DETECTOR], 'app/db.py', code).map(finding => [finding.id, finding.line, finding.rules[0]]), [['DET-SEC-SQL-FORMAT', 2, 'SEC-INJ-001']]);
		assert.deepEqual(scanFile([SQL_DETECTOR], 'app/db.js', code), [], 'glob does not match');
		assert.deepEqual(scanFile([SQL_DETECTOR], 'app/db.py', '# cur.execute(f"x {y}")\n'), []);
		assert.deepEqual(scanFile([SQL_DETECTOR], 'app/db.py', 'def f():\n    """Example:\n\n    cur.execute(f"x {y}")\n    """\n'), []);
		const excluded = { ...SQL_DETECTOR, exclude: ['**/legacy/**'] };
		assert.equal(detectorSelects(excluded, 'app/legacy/db.py'), false);
		assert.deepEqual(scanFile([SQL_DETECTOR], 'app/db.py', code.replace(/\n/g, '\r\n')).map(finding => finding.line), [2]);
	});

	it('limits findings, skips NUL files, and survives an invalid pattern', () => {
		assert.equal(scanText(SQL_DETECTOR, 'cur.execute(f"x {y}")\n'.repeat(20)).length, 5);
		assert.deepEqual(scanFile([SQL_DETECTOR], 'a.py', `x\0\n${'cur.execute(f"x {y}")\n'}`), []);
		assert.deepEqual(scanText({ ...SQL_DETECTOR, pattern: '(' }, 'anything'), []);
	});

	it('reports only what an edit introduced, once, and lists it for the finish check', () => {
		const session = new DetectorSession(() => [SQL_DETECTOR]);
		const old = 'cur.execute(f"old {y}")\nx = 1\n';
		session.baseline('a.py', old);
		assert.equal(session.check('a.py', old).text, '', 'same content: nothing to report');
		assert.equal(session.check('a.py', old.replace('x = 1', 'x = 2')).text, '', 'the old finding is not the edit\'s');
		const edited = `${old}cur.execute(f"new {z}")\n`;
		const report = session.check('a.py', edited);
		assert.match(report.text, /^Knowledge check: a\.py:3 \[SEC-INJ-001\] SQL is built with an f-string/);
		assert.equal(session.check('a.py', edited).text, '', 'identical content is not scanned twice');
		assert.deepEqual(session.introduced().map(entry => [entry.file, entry.finding.line]), [['a.py', 3]]);
		// Fixed again: it leaves the list.
		session.check('a.py', old);
		assert.deepEqual(session.introduced(), []);
		const restored = new DetectorSession(() => [SQL_DETECTOR]);
		session.check('a.py', edited);
		restored.restore(JSON.parse(JSON.stringify(session.toJSON())));
		assert.equal(restored.introduced().length, 1);
	});

	it('is cheap: a scan budget per session and only files a detector wants', () => {
		const session = new DetectorSession(() => [SQL_DETECTOR], { maxScans: 3 });
		assert.equal(session.wants('a.py'), true);
		assert.equal(session.wants('a.ts'), false);
		for (let index = 0; index < 6; index++) {
			session.check(`f${index}.py`, `cur.execute(f"q${index} {'{'}x{'}'}")\n`);
		}
		assert.equal(session.introduced().length, 3);
		assert.equal(new DetectorSession(() => []).active, false);
	});

	it('formats at most three findings and counts the rest', () => {
		const finding = { id: 'D', rules: ['R-ONE-001'], severity: 'warn' as const, line: 1, message: 'm', snippet: 's' };
		const text = formatFindings('a.py', [finding, { ...finding, line: 2 }, { ...finding, line: 3 }, { ...finding, line: 4 }]);
		assert.equal(text.split('\n').length, 4);
		assert.match(text, /1 more finding\(s\) in a\.py/);
		assert.equal(formatFindings('a.py', []), '');
	});
});

describe('the compiled pack detectors', { skip: REAL === undefined ? 'backend pack not found next to this checkout' : false }, () => {
	it('pass every fixture in TypeScript (positives match, negatives do not)', () => {
		assert.ok(REAL && REAL.length >= 20);
		assert.deepEqual(fixtureProblems(REAL ?? []), []);
	});

	it('are portable: every pattern compiles here and has the expected shape', () => {
		for (const detector of REAL ?? []) {
			assert.doesNotThrow(() => new RegExp(detector.pattern, `g${detector.flags ?? ''}`), detector.id);
			assert.ok(detector.rules.length > 0 && detector.globs.length > 0, detector.id);
			assert.ok((detector.fixtures?.pos.length ?? 0) >= 2 && (detector.fixtures?.neg.length ?? 0) >= 2, detector.id);
		}
	});
});
