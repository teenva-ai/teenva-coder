import { globMatches } from './context.ts';

/**
 * True when a file is inside the `glob` of a search call. Works like ripgrep: `*.ts` matches the file name in any folder,
 * and a glob with a slash matches the path from the workspace root. A plain folder such as `src/ui` selects everything in it.
 */
export function searchGlobMatches(workspaceRoot: string, filePath: string, glob: string): boolean {
	const root = `${workspaceRoot.replace(/\\/g, '/').replace(/\/$/, '')}/`;
	const relative = (value: string): string => {
		const plain = value.replace(/\\/g, '/').trim();
		return (plain.startsWith(root) ? plain.slice(root.length) : plain).replace(/^(?:\.?\/)+/, '');
	};
	const pattern = relative(glob).replace(/\/$/, '');
	const file = relative(filePath);
	return !pattern || expandBraces(pattern).some(item => globMatches(item, file) || globMatches(`${item}/**`, file));
}

/** `*.{ts,js}` becomes `*.ts` and `*.js`. */
function expandBraces(pattern: string): string[] {
	const match = /\{([^{}]*,[^{}]*)\}/.exec(pattern);
	if (!match) {
		return [pattern];
	}
	const before = pattern.slice(0, match.index);
	const after = pattern.slice(match.index + match[0].length);
	return match[1]!.split(',').flatMap(option => expandBraces(`${before}${option}${after}`));
}
