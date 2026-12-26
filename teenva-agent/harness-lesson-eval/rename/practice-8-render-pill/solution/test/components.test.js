import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPill, renderBadgeList } from '../src/components/index.js';

test('renders', () => {
	assert.equal(renderPill('new'), '<span class="pill">new</span>');
	assert.equal(renderBadgeList(['a']), renderPill('a'));
});
