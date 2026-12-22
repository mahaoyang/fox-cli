// Runs the first handler that recognises the operation. A handler returns undefined to pass.
export function dispatchTo(handlers) {
  return async request => {
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
