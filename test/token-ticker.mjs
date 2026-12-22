import assert from 'node:assert/strict';
import { createTokenTicker } from '../public/features/conversation/token-ticker.js';
const ticker = createTokenTicker();
const value = () => Number(ticker.text().match(/≈([\d,]+)/)?.[1].replaceAll(',', '') || 0);
const run = n => { for (let i = 0; i < n; i++) { const before = value(); ticker.tick(); assert.ok(value() >= before); } };
run(600); assert.equal(value(), 0, 'waiting before any output shows no count');
ticker.aim(500, 'a'); ticker.tick();
assert.ok(value() > 0 && value() < 500, 'climbs instead of jumping');
run(5000); assert.equal(value(), 500, 'without new output the count stops at the estimate');
ticker.aim(480, 'a'); run(100); assert.equal(value(), 500, 'never steps back within a turn');
ticker.aim(10, 'b'); assert.equal(value(), 0, 'a new turn restarts');
ticker.reset(); assert.equal(ticker.text(), '');
for (const [count, label] of [
  [999, '999'], [1000, '1.0k'], [3221, '3.2k'], [999_999, '999.9k'], [1_000_000, '1.0m'],
  [1_500_000, '1.5m'], [999_999_999, '999.9m'], [1_000_000_000, '1.0b'], [2_400_000_000, '2.4b'],
]) {
  ticker.aim(count, count);
  for (let i = 0; i < 500; i++) ticker.tick();
  assert.equal(ticker.text(), ` · ↓ ≈${label} tokens`);
}
console.log('PASS: smooth live token display and one-decimal k/m/b formatting');
