import test from 'node:test';
import assert from 'node:assert/strict';
import { renderComment } from '../src/comment.js';
import { notification } from '../src/feed.js';
import { renderPage } from '../src/page.js';
import { render } from '../src/template.js';

test('a plain comment', () => {
	assert.equal(renderComment({ author: ' Ann ', text: 'one\ntwo' }), '<article><h3>Ann</h3><p>one<br>two</p></article>');
});

test('a page without comments', () => {
	assert.equal(renderPage('News', []), '<title>News</title><h1>News</h1><p>No comments yet</p>');
});

test('text and html values', () => {
	assert.equal(render('{{a}}, {{{a}}}, {{b}}', { a: '<i>', b: 5 }), '&lt;i&gt;, <i>, 5');
});

test('a page with a comment', () => {
	assert.equal(renderPage('News', [{ author: 'Ann', text: 'x' }]).endsWith('<h3>Ann</h3><p>x</p></article>'), true);
});

test('a notification', () => {
	assert.equal(notification([{ author: 'Ann', text: 'x' }, { author: 'Bob ', text: 'a < b\nyes' }]), 'Bob: a < b yes');
	assert.equal(notification([]), 'No comments yet');
});

test('special characters in a comment', () => {
	assert.equal(
		renderComment({ author: 'Tom <TJ>', text: 'a < b & c' }),
		'<article><h3>Tom &lt;TJ&gt;</h3><p>a &lt; b &amp; c</p></article>',
	);
});
