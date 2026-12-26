import { tenantClient } from './tenant-client.js';

export function reportClient(tenant, large) {
	const deadline = large ? 60000 : 5000;
	return tenantClient(tenant, { deadline, attempts: 2 });
}
