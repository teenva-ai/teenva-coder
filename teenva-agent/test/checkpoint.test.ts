import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filesToRestore, restoreNotice } from '../src/checkpoint.ts';

describe('checkpoint restore', () => {
	it('returns workspace files and leaves a transcript array untouched', () => {
		const transcript = ['change the file', 'Updated a.ts'];
		const files = filesToRestore('/repo', [
			{ path: '/repo/a.ts', content: 'before' },
			{ path: '/repo/new.ts', content: null },
			{ path: '/etc/passwd', content: 'outside' },
		]);
		assert.deepEqual(files, [
			{ path: '/repo/a.ts', content: 'before' },
			{ path: '/repo/new.ts', content: null },
		]);
		assert.deepEqual(transcript, ['change the file', 'Updated a.ts']);
	});
});

describe('checkpoint restore notice', () => {
	it('is the plain notice without a warning', () => {
		assert.deepEqual(restoreNotice(1, undefined), { message: 'Restored 1 file. The chat transcript was left in place.', warning: false });
		assert.equal(restoreNotice(3).message, 'Restored 3 files. The chat transcript was left in place.');
	});

	it('carries the side-effect warning and still says the transcript stays', () => {
		const notice = restoreNotice(2, 'Restored 2 files. These terminal commands ran after the checkpoint and were NOT reverted:\n- npm install x (package change)');
		assert.equal(notice.warning, true);
		assert.match(notice.message, /NOT reverted/);
		assert.match(notice.message, /chat transcript was left in place\.$/);
	});
});
