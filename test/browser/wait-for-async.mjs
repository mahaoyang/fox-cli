import { setTimeout as delay } from 'node:timers/promises';

// Playwright waitForFunction treats a returned Promise as truthy before it settles.
// Poll asynchronous predicates explicitly and inspect their resolved value.
export async function waitForAsync(page, predicate, argument, { timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;
  do {
    if (await page.evaluate(predicate, argument)) return;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Asynchronous browser condition did not become true within ${timeout} ms: ${String(predicate)}`);
}
