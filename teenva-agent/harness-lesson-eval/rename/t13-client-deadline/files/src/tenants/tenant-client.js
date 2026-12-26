import { createClient } from '../http/client.js';

export function tenantClient(tenant, options) {
	return createClient({ ...options, headers: { 'x-tenant': tenant } });
}
