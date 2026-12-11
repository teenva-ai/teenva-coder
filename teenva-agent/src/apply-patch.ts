export interface PatchHunk {
	oldText: string;
	newText: string;
}

export interface PatchFileChange {
	action: 'update' | 'add' | 'delete';
	path: string;
	hunks: PatchHunk[];
}

/** Parse the `*** Begin Patch` grammar. A bad line is an error. Nothing is applied here. */
export function parseApplyPatch(source: string): { files: PatchFileChange[] } | { error: string } {
	const text = source.replace(/\r\n/g, '\n');
	const begin = text.indexOf('*** Begin Patch');
	const end = text.indexOf('*** End Patch');
	if (begin < 0 || end < begin) {
		return { error: 'apply_patch requires *** Begin Patch and *** End Patch' };
	}
	const body = text.slice(begin + '*** Begin Patch'.length, end);
	const files: PatchFileChange[] = [];
	let current: PatchFileChange | undefined;
	let oldLines: string[] | undefined;
	let newLines: string[] | undefined;

	const flushHunk = () => {
		if (!current || !oldLines || !newLines) {
			return;
		}
		current.hunks.push({ oldText: oldLines.join('\n'), newText: newLines.join('\n') });
		oldLines = undefined;
		newLines = undefined;
	};

	for (const line of body.split('\n')) {
		if (line.startsWith('*** ')) {
			flushHunk();
			const update = /^\*\*\* Update File: (.+)$/.exec(line);
			const add = /^\*\*\* Add File: (.+)$/.exec(line);
			const remove = /^\*\*\* Delete File: (.+)$/.exec(line);
			if (update) {
				current = { action: 'update', path: update[1].trim(), hunks: [] };
				files.push(current);
			} else if (add) {
				current = { action: 'add', path: add[1].trim(), hunks: [] };
				files.push(current);
			} else if (remove) {
				current = { action: 'delete', path: remove[1].trim(), hunks: [] };
				files.push(current);
			} else {
				return { error: `Unrecognized patch header: ${line}` };
			}
			continue;
		}
		if (!current) {
			if (line.trim() === '') {
				continue;
			}
			return { error: `Patch text before a file header: ${line}` };
		}
		if (line.startsWith('@@')) {
			flushHunk();
			oldLines = [];
			newLines = [];
			continue;
		}
		if (oldLines && newLines) {
			if (line.startsWith('+')) {
				newLines.push(line.slice(1));
			} else if (line.startsWith('-')) {
				oldLines.push(line.slice(1));
			} else if (line.startsWith('\\')) {
				continue;
			} else if (line.startsWith(' ')) {
				oldLines.push(line.slice(1));
				newLines.push(line.slice(1));
			} else if (line === '') {
				oldLines.push('');
				newLines.push('');
			} else {
				return { error: `Patch line must start with a space, +, or -: ${line}` };
			}
			continue;
		}
		if (line.trim() === '') {
			continue;
		}
		if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) {
			oldLines = [];
			newLines = [];
		} else {
			return { error: `Expected @@ before hunk lines: ${line}` };
		}
		if (line.startsWith('+')) {
			newLines!.push(line.slice(1));
		} else if (line.startsWith('-')) {
			oldLines!.push(line.slice(1));
		} else {
			oldLines!.push(line.slice(1));
			newLines!.push(line.slice(1));
		}
	}
	flushHunk();
	if (files.length === 0) {
		return { error: 'apply_patch has no files' };
	}
	return { files };
}

/** Replace each hunk once. A miss or a second match leaves the caller with the original text. */
export function applyUpdate(content: string, hunks: PatchHunk[]): { content: string } | { error: string } {
	let next = content;
	for (const hunk of hunks) {
		if (!hunk.oldText) {
			return { error: 'hunk has no removed or context lines' };
		}
		const matches = countOccurrences(next, hunk.oldText);
		if (matches !== 1) {
			return { error: `hunk matched ${matches} time(s)` };
		}
		next = next.replace(hunk.oldText, hunk.newText);
	}
	return { content: next };
}

function countOccurrences(content: string, needle: string): number {
	let count = 0;
	let from = 0;
	while (from <= content.length) {
		const at = content.indexOf(needle, from);
		if (at < 0) {
			return count;
		}
		count++;
		from = at + needle.length;
	}
	return count;
}
