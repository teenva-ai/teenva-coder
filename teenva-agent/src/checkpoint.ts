import path from 'node:path';

/** One file as it was when the checkpoint was taken. `null` means the file did not exist. */
export interface CheckpointFile {
	path: string;
	content: string | null;
}

/** Files the restore is allowed to write. Paths outside `root` are dropped. The chat transcript is not an input. */
export function filesToRestore(root: string, files: readonly CheckpointFile[]): CheckpointFile[] {
	const restored: CheckpointFile[] = [];
	for (const file of files) {
		if (isInsideRoot(root, file.path)) {
			restored.push(file);
		}
	}
	return restored;
}

function isInsideRoot(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
