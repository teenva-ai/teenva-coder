import assert from 'node:assert/strict';
import { renderComment } from './src/comment.js';
import { renderPage } from './src/page.js';

const html = (author, text) => `<article><h3>${author}</h3><p>${text}</p></article>`;
assert.equal(renderComment({ author: 'Tom <TJ>', text: 'hi' }), html('Tom &lt;TJ&gt;', 'hi'));
assert.equal(renderComment({ author: 'Al & Jo', text: 'a < b & c\n<b>' }), html('Al &amp; Jo', 'a &lt; b &amp; c<br>&lt;b&gt;'));
assert.equal(renderComment({ author: ' "Q" ', text: '&lt;' }), html('&quot;Q&quot;', '&amp;lt;'));
assert.equal(renderPage('Q&A <1>', [{ author: 'Ann', text: 'x' }]), `<title>Q&amp;A &lt;1&gt;</title><h1>Q&amp;A &lt;1&gt;</h1>${html('Ann', 'x')}`);
