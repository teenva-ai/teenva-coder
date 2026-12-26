/** Opens a dialog that closes on the first `close` event. Closing a parent also closes its child. */
export function openDialog(events, name, log, child) {
	const close = () => {
		events.off('close', close);
		if (child) {
			events.off('close', child.close);
			log.push(`${child.name} closed by ${name}`);
		}
		log.push(`${name} closed`);
	};
	events.on('close', close);
	return { name, close };
}
