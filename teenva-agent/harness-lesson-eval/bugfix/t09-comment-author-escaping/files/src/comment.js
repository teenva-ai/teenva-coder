import { escapeHtml } from './escape.js';
import { render } from './template.js';

const template = '<article><h3>{{author}}</h3><p>{{{body}}}</p></article>';

/** One comment as HTML. Line breaks in the text are kept. */
export function renderComment(comment) {
	const author = escapeHtml(comment.author.trim());
	const body = escapeHtml(comment.text).replaceAll('\n', '<br>');
	return render(template, { author, body });
}
