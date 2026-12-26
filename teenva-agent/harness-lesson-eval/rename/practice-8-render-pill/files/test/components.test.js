import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBadge, renderBadgeList } from '../src/components/index.js';

test('renders', () => {
	assert.equal(renderBadge('new'), '<span class="pill">new</span>');
	assert.equal(renderBadgeList(['a']), renderBadge('a'));
});
