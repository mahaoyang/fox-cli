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
const button = (_kind, active = false, disabled = false) => ({
  disabled,
  getAttribute: () => String(active),
  focus() { focused = this; },
  scrollIntoView() { scrolled = this; },
});
const models = [button('model'), button('model', true), button('model'), button('model', false, true)];
const modal = {
  classList: { contains: () => hidden },
  querySelectorAll: selector => selector.includes('[data-model-pick]') && selector.includes('[data-model-toggle]') ? models : [],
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
key('ArrowUp'); assert.equal(focused, models[0]);
key('ArrowUp'); assert.equal(focused, models[0], 'clamp at first model');
assert.deepEqual(key('ArrowLeft'), [false, false], 'horizontal arrows are left to the page');
key('ArrowDown', true); assert.equal(focused, models[0], 'composition must not navigate');
assert.deepEqual(key('Enter'), [false, false], 'native button confirmation remains available');
hidden = true;
assert.deepEqual(key('ArrowDown'), [false, false], 'release arrows after close');
hidden = false;
console.log('PASS: model picker arrow capture, navigation, boundaries, and close');
