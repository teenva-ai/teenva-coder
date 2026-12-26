import { renderComment } from './comment.js';
import { render } from './template.js';

const layout = '<title>{{title}}</title><h1>{{title}}</h1>{{{content}}}';

export function renderPage(title, comments) {
	const content = comments.length > 0 ? comments.map(renderComment).join('') : '<p>No comments yet</p>';
	return render(layout, { title, content });
}
