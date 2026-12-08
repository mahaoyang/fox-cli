// Safe application errors carry transport-neutral codes and HTTP mappings.
export class ApplicationError extends Error {
  constructor(message, { code = 'conflict', status = 409 } = {}) {
    super(message);
    this.name = 'ApplicationError';
    this.code = code;
    this.status = status;
  }
}

// The queue owns execution for this session and the direct request did not start.
export const QUEUE_BUSY = 'queue_busy';
export const RESULT_UNCONFIRMED = 'result_unconfirmed';

export class UnconfirmedResultError extends ApplicationError {
  constructor(cause) {
    super(`请求结果待核实：${cause.message || cause}`, { status: 502, code: RESULT_UNCONFIRMED });
    this.cause = cause;
  }
}
