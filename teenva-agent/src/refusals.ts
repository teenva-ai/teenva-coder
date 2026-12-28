import path from 'node:path';

type Approve = (action: string) => Promise<boolean>;

/** The answer of a tool whose approval was refused. Under 300 characters, so it is not read as the output of a check. */
export function refusedText(tool: string, asked: boolean): string {
	return asked
		? `${tool} was not approved: the user said no. Do not try to get the same result with another tool or command, and do not ask again. Do the parts that do not need it, then finish and say what was not done.`
		: `${tool} was not approved`;
}

const REMOVES = /^delete |\b(?:rm|rmdir|unlink|shred|trash)\b|\bgit clean\b|\s-delete\b/;

/** The paths a deleting action names, without options and shell words. */
function targets(action: string): string[] {
	return action.replace(/^(?:delete|run) /, '').split(/[\s;|&'"()]+/)
		.filter(word => word && !word.startsWith('-') && !/^(?:rm|rmdir|unlink|shred|trash|git|clean|find|sudo|\d?>.*|\.|\/)$/.test(word))
		.map(word => path.posix.normalize(word).replace(/\/$/, ''));
}

const covers = (a: string, b: string) => a === b || b.startsWith(`${a}/`);

/** True when the user already refused this: the same action, or removing the same file or folder in another way. */
function alreadyRefused(action: string, refused: readonly string[]): boolean {
	return refused.some(earlier => earlier === action || (REMOVES.test(earlier) && REMOVES.test(action)
		&& targets(earlier).some(a => targets(action).some(b => covers(a, b) || covers(b, a)))));
}

/** Asks the user once. What they refused in this run is refused again without a new question. */
export function rememberRefusals(approve: Approve): Approve {
	const refused: string[] = [];
	return async action => {
		if (alreadyRefused(action, refused)) {
			return false;
		}
		const allowed = await approve(action);
		if (!allowed) {
			refused.push(action);
		}
		return allowed;
	};
}
