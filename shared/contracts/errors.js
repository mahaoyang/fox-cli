// Safe application errors carry transport-neutral codes and HTTP mappings.
export class ApplicationError extends Error {
  constructor(message, { code = 'conflict', status = 409 } = {}) {
    super(message);
    this.name = 'ApplicationError';
    this.code = code;
    this.status = status;
  }
}
