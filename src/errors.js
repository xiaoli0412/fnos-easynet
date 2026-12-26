export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', details } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class CoreError extends Error {
  constructor(message, { status = 0, code = 'CORE_UNAVAILABLE', cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CoreError';
    this.status = status;
    this.code = code;
  }
}
