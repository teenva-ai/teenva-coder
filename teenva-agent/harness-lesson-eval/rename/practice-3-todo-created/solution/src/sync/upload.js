const SYNCED = /^todo\/(created|toggled)$/;

export function upload(queue) {
	return action => {
		if (SYNCED.test(action.type)) queue.push(action);
	};
}
