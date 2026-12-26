import { escapeHtml } from './escape.js';

/**
 * Fills a template. `{{name}}` inserts the value as text, `{{{name}}}` inserts it as HTML.
 */
export function render(template, data) {
	return template.replace(/\{\{\{(\w+)\}\}\}|\{\{(\w+)\}\}/g, (_, html, text) => (html ? String(data[html] ?? '') : escapeHtml(data[text] ?? '')));
}
