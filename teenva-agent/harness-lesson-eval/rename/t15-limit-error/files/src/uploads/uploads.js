import { DiskQuotaError, QuotaError } from '../errors.js';

export function createUploads({ perDay, disk }) {
	let count = 0;
	let used = 0;
	return size => {
		if (count >= perDay) throw new QuotaError('daily limit reached');
		if (used + size > disk) throw new DiskQuotaError('disk is full');
		count++;
		used += size;
		return count;
	};
}
