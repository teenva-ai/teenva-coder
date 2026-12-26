export function slugify(text) {
	return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function slugifyPath(path) {
	return path.split('/').map(slugify).join('/');
}
