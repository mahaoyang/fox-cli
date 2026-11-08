import assert from 'node:assert/strict';
import { bindModelKeyboard } from '../public/features/models/keyboard.js';

let hidden = false, listener, focused, scrolled;
const root = {
  get activeElement() { return focused; },
  addEventListener(type, callback, capture) {
    assert.equal(type, 'keydown');
    assert.equal(capture, true);
    listener = callback;
  },
};
const button = (kind, active = false, disabled = false) => ({
  disabled,
  matches: selector => selector === `[data-${kind}]`,
  getAttribute: () => String(active),
  closest: () => effortGroup,
  focus() { focused = this; },
  scrollIntoView() { scrolled = this; },
});
const models = [button('model'), button('model', true), button('model'), button('model', false, true)];
const efforts = [button('effort'), button('effort', true), button('effort')];
const effortGroup = { querySelectorAll: () => efforts };
const modal = {
  classList: { contains: () => hidden },
  querySelectorAll: selector => selector === '[data-model]' ? models : efforts,
};
bindModelKeyboard(modal, root);
function key(key, composing = false) {
  let prevented = false, stopped = false;
  listener({ key, isComposing: composing, preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
  return [prevented, stopped];
}
assert.deepEqual(key('ArrowDown'), [true, true]);
assert.equal(focused, models[2]);
assert.equal(scrolled, focused);
key('ArrowDown'); assert.equal(focused, models[2], 'clamp at last enabled model');
key('ArrowUp'); assert.equal(focused, models[1]);
key('ArrowRight'); assert.equal(focused, efforts[2]);
key('ArrowLeft'); assert.equal(focused, efforts[1]);
key('ArrowLeft'); key('ArrowLeft'); assert.equal(focused, efforts[0]);
key('ArrowUp'); assert.equal(focused, models[0], 'return to model choices from effort row');
key('ArrowDown', true); assert.equal(focused, models[0], 'composition must not navigate');
assert.deepEqual(key('Enter'), [false, false], 'native button confirmation remains available');
hidden = true;
assert.deepEqual(key('ArrowDown'), [false, false], 'release arrows after close');
hidden = false;
efforts.length = 0;
assert.deepEqual(key('ArrowRight'), [true, true], 'consume arrows even without effort options');
assert.equal(focused, models[0]);
console.log('PASS: model picker arrow capture, navigation, boundaries, missing efforts and close');
