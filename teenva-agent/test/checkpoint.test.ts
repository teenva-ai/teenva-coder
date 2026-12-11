import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filesToRestore } from '../src/checkpoint.ts';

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
