export function interpretHookStdout(stdout: string) {
	return JSON.parse(stdout);
}
