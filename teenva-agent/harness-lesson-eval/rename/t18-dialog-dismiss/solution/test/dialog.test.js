import test from 'node:test';
import assert from 'node:assert/strict';
import { Dialog } from '../src/widgets/index.js';

test('reports the reason once', () => {
	const reasons = [];
	const dialog = new Dialog({ onDismiss: reason => reasons.push(reason) });
	dialog.key('Escape');
	dialog.close();
	assert.deepEqual(reasons, ['escape']);
	assert.equal(dialog.open, false);
});
