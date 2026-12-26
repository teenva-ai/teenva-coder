export function greet() {
	return { send: (to, text) => `${to}: ${text}` };
}
