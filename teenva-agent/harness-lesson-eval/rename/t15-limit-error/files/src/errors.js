export class AppError extends Error {
	constructor(message, code) {
		super(message);
		this.name = new.target.name;
		this.code = code;
	}
}

export class QuotaError extends AppError {
	constructor(message) {
		super(message, 'E_QUOTA');
	}
}

export class DiskQuotaError extends QuotaError {}

export class LoginError extends AppError {
	constructor(message) {
		super(message, 'E_LOGIN');
	}
}
