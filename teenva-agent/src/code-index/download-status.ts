/**
 * Byte and speed text for the embedding-model download status.
 */

export function formatByteSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) {
		return '0 B';
	}
	if (bytes < 1024) {
		return `${Math.round(bytes)} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDownloadSpeed(bytesPerSecond: number): string {
	if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
		return '0 B/s';
	}
	return `${formatByteSize(bytesPerSecond)}/s`;
}

/** Smoothed receive rate from successive byte counts. */
export class ByteRate {
	private lastBytes = 0;
	private lastAt = 0;
	private rate = 0;

	update(bytes: number, now = Date.now()): number {
		if (this.lastAt === 0) {
			this.lastBytes = bytes;
			this.lastAt = now;
			return this.rate;
		}
		const elapsed = (now - this.lastAt) / 1000;
		if (elapsed < 0.25) {
			return this.rate;
		}
		const instant = Math.max(0, bytes - this.lastBytes) / elapsed;
		this.rate = this.rate === 0 ? instant : this.rate * 0.6 + instant * 0.4;
		this.lastBytes = bytes;
		this.lastAt = now;
		return this.rate;
	}

	reset(): void {
		this.lastBytes = 0;
		this.lastAt = 0;
		this.rate = 0;
	}
}
