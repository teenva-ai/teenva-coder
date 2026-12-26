const REQUIRED = 'clock mailer users';

export function health(container) {
	const missing = REQUIRED.split(' ').filter(name => !container.resolve(name));
	return missing.length ? `missing: ${missing.join(', ')}` : 'ok';
}
