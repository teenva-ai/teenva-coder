import { slugifyPath } from '../../text/src/index.js';
import { applyPipeline } from './pipeline.js';

export function post({ title, folder, tags = [] }) {
	return {
		url: `/${slugifyPath(folder)}/${applyPipeline('post', title)}`,
		tags: tags.map(tag => applyPipeline('tag', tag)),
	};
}
