import assert from 'node:assert/strict';
import { exactCountdown, resetCountdown, billingResetCountdown } from '../public/components/account-usage/countdown.js';

const now = 1700000000000;
const remaining = seconds => resetCountdown(now / 1000 + seconds, now);
assert.equal(remaining(2 * 86400 + 86399), '2天');
assert.equal(remaining(2 * 86400), '2天');
assert.equal(remaining(2 * 86400 - 1), '1天');
assert.equal(remaining(1.5 * 86400), '1天');
assert.equal(remaining(1.5 * 86400 - 1), '35小时');
assert.equal(remaining(86400), '24小时');
assert.equal(remaining(86399), '23小时');
assert.equal(remaining(7200), '2小时');
assert.equal(remaining(7199), '1小时');
assert.equal(remaining(5400), '1小时');
assert.equal(remaining(5399), '89分钟');
assert.equal(remaining(3600), '60分钟');
assert.equal(remaining(3599), '59分钟');
assert.equal(remaining(119), '1分钟');
assert.equal(remaining(59), '0分钟');
assert.equal(remaining(-60), '0分钟');
for (const value of [undefined, null, NaN, Infinity, 0]) assert.equal(resetCountdown(value, now), '');
const exact = seconds => exactCountdown(now / 1000 + seconds, now);
assert.equal(exact(3 * 86400 + 5 * 3600 + 12 * 60 + 59), '3天5小时', 'days leave no room for minutes');
assert.equal(exact(86400 + 60), '1天');
assert.equal(exact(14 * 60), '14分钟');
assert.equal(exact(2 * 3600 + 14 * 60), '2小时14分');
assert.equal(exact(3600), '1小时');
assert.equal(exact(59), '不到1分钟');
for (const seconds of [0, -60, NaN]) assert.equal(exact(seconds), '');
for (const value of [undefined, null, NaN, Infinity, 0]) assert.equal(exactCountdown(value, now), '');
console.log('PASS: reset countdown units, truncation, expired and missing timestamps');
const reset = now + 36 * 3600000;
for (const value of [reset, reset / 1000, String(reset / 1000), new Date(reset).toISOString()]) {
  assert.equal(billingResetCountdown(value, now), '1天');
}
assert.equal(billingResetCountdown(reset - 1000, now), '35小时');
for (const value of [undefined, null, '', 'invalid', 0]) assert.equal(billingResetCountdown(value, now), '');
console.log('PASS: Kiro billing reset dates and timestamps share countdown thresholds');
