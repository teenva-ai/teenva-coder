/** Runs each task when the app is ready and returns the list of finished task names. */
export function runWhenReady(events, tasks) {
	const done = [];
	for (const [name, task] of Object.entries(tasks)) {
		events.once('ready', payload => {
			task(payload);
			done.push(name);
		});
	}
	return done;
}
