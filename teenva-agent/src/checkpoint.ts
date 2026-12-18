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

/**
 * What the user is told after a restore. Without a side-effect warning it is the plain notice. With one, the warning
 * already starts with "Restored N files." and names the terminal commands that were not reverted.
 */
export function restoreNotice(restored: number, warning?: string): { message: string; warning: boolean } {
	if (warning) {
		return { message: `${warning}\nThe chat transcript was left in place.`, warning: true };
	}
	const files = restored === 1 ? '1 file' : `${restored} files`;
	return { message: `Restored ${files}. The chat transcript was left in place.`, warning: false };
}
