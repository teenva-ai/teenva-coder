import path from 'node:path';

/** These four tools talk to GitHub. Status and diff use local git. Pull requests and checks use `gh`. */
export const FORGE_NAME = 'github';
export const FORGE_CAP = 8_000;

export function capForgeOutput(text: string): string {
	if (text.length <= FORGE_CAP) {
		return text;
	}
	return `${text.slice(0, FORGE_CAP)}\n…[forge output truncated]`;
}

export function forgeHeader(): string {
	return `Forge: ${FORGE_NAME}`;
}

export function failingCheckLines(text: string): string {
	const failing = text.split('\n').map(line => line.trim()).filter(line => line.length > 0 && /(^|\s)(fail|failing|failure|failed)(\s|$)/i.test(line));
	if (failing.length === 0) {
		return 'No failing checks.';
	}
	return failing.join('\n');
}

export function pullRequestBase(base: string): string | undefined {
	const text = base.trim();
	if (text.length === 0 || text.startsWith('-') || !/^[A-Za-z0-9._/-]+$/.test(text)) {
		return undefined;
	}
	return text;
}

export function diffPathArg(root: string, inputPath: string): string | { error: string } {
	const resolved = path.resolve(root, inputPath);
	const relative = path.relative(root, resolved);
	if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes('\n')) {
		return { error: `path is outside the workspace: ${inputPath}` };
	}
	return relative;
}
