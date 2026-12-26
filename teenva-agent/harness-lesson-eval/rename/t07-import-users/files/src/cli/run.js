import * as commands from '../commands/index.js';
import { handlerName } from './names.js';

export function run(context, [command, ...args]) {
	const handler = commands[handlerName(command)];
	if (!handler) return { code: 2, output: `unknown command: ${command}` };
	return { code: 0, output: handler(context, args) };
}
