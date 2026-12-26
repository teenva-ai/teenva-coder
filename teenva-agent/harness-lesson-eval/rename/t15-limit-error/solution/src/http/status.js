const STATUS = { LimitError: 429, DiskQuotaError: 507, LoginError: 401 };

export function statusOf(error) {
	return STATUS[error.name] ?? 500;
}
