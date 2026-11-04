import { actionResult } from '../result.mjs';

export function createTaskExecutionActions({ runner, promptService, modelService, compactService, sessions }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'prompt') {
        const data = input, sessionId = data.sessionId || sessions.get(id);
        const task = promptService.start(item, sessionId, data);
        if (data.async === true) return actionResult( 202, { task: runner.get(id, sessionId, task.taskId) });
        return actionResult( 200, { result: await task.promise });
      }
      if (command === 'model') {
        const data = input, sessionId = data.sessionId || sessions.get(id);
        return actionResult( 200, await modelService.change(item, sessionId, data));
      }
      if (command === 'compact') {
        const data = input, sessionId = data.sessionId || sessions.get(id);
        const result = await compactService.run(item, sessionId, data);
        return actionResult( data.async ? 202 : 200, result);
      }
  };
}
