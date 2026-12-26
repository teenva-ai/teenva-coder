export class AppError extends Error {
	constructor(message, code) {
		super(message);
		this.name = new.target.name;
		this.code = code;
	}
}

export class LimitError extends AppError {
	constructor(message) {
		super(message, 'E_QUOTA');
	}
}

export class DiskQuotaError extends LimitError {}

export class LoginError extends AppError {
	constructor(message) {
		super(message, 'E_LOGIN');
	}
}
