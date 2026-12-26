import { readFileSync } from 'node:fs';
import * as widgets from '../widgets/index.js';

const read = name => readFileSync(new URL(`../../content/${name}`, import.meta.url), 'utf8');

function build(widget, attributes, handlers) {
	const options = Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, name.startsWith('on') ? handlers[value] : value]));
	return new widgets[widget](options);
}

export function openPopup(name, handlers) {
	const { widget, ...attributes } = JSON.parse(read('popups.json'))[name];
	return build(widget, attributes, handlers);
}

export function openHelp(handlers) {
	return [...read('help.html').matchAll(/<x-(\w)(\w+) ([^>]*)>/g)].map(([, first, rest, text]) => {
		const attributes = Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
		return build(first.toUpperCase() + rest, attributes, handlers);
	});
}
