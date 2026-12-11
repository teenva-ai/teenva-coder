const BLOCKED = new Set([
	'rm', 'rmdir', 'unlink', 'mv', 'cp', 'dd', 'touch', 'mkdir', 'ln', 'chmod',
	'chown', 'truncate', 'install', 'patch', 'rsync', 'tee', 'sed',
]);

const GIT_READONLY = new Set(['status', 'diff', 'log', 'show']);
const READONLY = new Set(['ls', 'rg', 'grep', 'find', 'cat', 'pwd']);
const WRAPPERS = new Set(['bash', 'sh', 'zsh', 'dash']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

export function planModeBlockReason(command: string): string | undefined {
	for (const segment of splitSegments(command)) {
		const reason = segmentReason(segment.trim());
		if (reason) {
			return reason;
		}
	}
	return undefined;
}

function segmentReason(segment: string): string | undefined {
	if (!segment) {
		return undefined;
	}
	if (hasRedirect(segment)) {
		return 'output redirection can modify files, and file modifications are blocked in plan mode';
	}
	const tokens = tokenize(segment);
	const command = tokens[0];
	if (!command) {
		return 'empty command';
	}
	if (WRAPPERS.has(command)) {
		const flag = tokens.indexOf('-c');
		if (flag === -1) {
			return `${command} is not a read-only plan-mode command`;
		}
		const script = tokens[flag + 1];
		if (!script) {
			return `${command} -c is missing a script`;
		}
		return planModeBlockReason(script);
	}
	if (BLOCKED.has(command)) {
		return `${command} can modify files, and file modifications are blocked in plan mode`;
	}
	if (command === 'git') {
		const sub = tokens.slice(1).find(token => !token.startsWith('-'));
		if (sub && GIT_READONLY.has(sub)) {
			return undefined;
		}
		return `git ${sub ?? ''} is not a read-only plan-mode command`.replace('  ', ' ');
	}
	if (PACKAGE_MANAGERS.has(command)) {
		const sub = tokens[1];
		if (sub === '--version' || sub === '-v') {
			return undefined;
		}
		return `${command} ${sub ?? ''} is not a read-only plan-mode command`.trim();
	}
	if (READONLY.has(command)) {
		return undefined;
	}
	return `${command} is not a read-only plan-mode command`;
}

function splitSegments(command: string): string[] {
	const parts: string[] = [];
	let current = '';
	let quote: string | undefined;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (quote) {
			current += ch;
			if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			current += ch;
			continue;
		}
		const next = command[i + 1];
		if (ch === ';' || (ch === '&' && next === '&') || (ch === '|' && next === '|') || ch === '|') {
			parts.push(current);
			current = '';
			if (ch !== ';') {
				i++;
			}
			continue;
		}
		current += ch;
	}
	parts.push(current);
	return parts;
}

function tokenize(input: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let quote: string | undefined;
	for (const ch of input) {
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = '';
			}
			continue;
		}
		current += ch;
	}
	if (current) {
		tokens.push(current);
	}
	return tokens;
}

const AUTO_GIT = new Set(['status', 'diff', 'log', 'show']);
const AUTO_NPM_SCRIPTS = new Set(['test', 'lint', 'typecheck']);

/** Allowlisted commands run without a card. Everything else waits for approval. */
export function terminalNeedsApproval(command: string): boolean {
	const segments = splitSegments(command).map(segment => segment.trim()).filter(segment => segment.length > 0);
	if (segments.length === 0) {
		return true;
	}
	return segments.some(segment => !segmentIsAllowlisted(segment));
}

function segmentIsAllowlisted(segment: string): boolean {
	if (hasRedirect(segment)) {
		return false;
	}
	const tokens = tokenize(segment);
	const command = tokens[0];
	if (!command || WRAPPERS.has(command)) {
		return false;
	}
	if (command === 'git') {
		const sub = tokens.slice(1).find(token => !token.startsWith('-'));
		return sub !== undefined && AUTO_GIT.has(sub);
	}
	if (PACKAGE_MANAGERS.has(command)) {
		const sub = tokens[1];
		if (sub === 'test') {
			return true;
		}
		return sub === 'run' && AUTO_NPM_SCRIPTS.has(tokens[2] ?? '');
	}
	if (command === 'npx' && tokens[1] === 'tsc') {
		return true;
	}
	if (command === 'tsc' || command === 'pytest') {
		return true;
	}
	if ((command === 'cargo' || command === 'go') && tokens[1] === 'test') {
		return true;
	}
	return false;
}

function hasRedirect(segment: string): boolean {
	let quote: string | undefined;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === '\'') {
			quote = ch;
			continue;
		}
		if (ch === '>') {
			return true;
		}
	}
	return false;
}
