// Page zoom from the keyboard and the mouse wheel, since the window has no menu to provide it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { zoomActionForKey, nextZoomLevel, clampZoomLevel, MAX_ZOOM_LEVEL, MIN_ZOOM_LEVEL } = require('../dist/zoom.js');

const key = (k, code, extra = {}) => ({ type: 'keyDown', key: k, code, control: true, shift: false, alt: false, meta: false, ...extra });

test('Ctrl with plus, equals or the keypad plus zooms in', () => {
  assert.equal(zoomActionForKey(key('=', 'Equal')), 'in');
  assert.equal(zoomActionForKey(key('+', 'Equal', { shift: true })), 'in');
  assert.equal(zoomActionForKey(key('+', 'NumpadAdd')), 'in');
});

test('Ctrl with minus or the keypad minus zooms out', () => {
  assert.equal(zoomActionForKey(key('-', 'Minus')), 'out');
  assert.equal(zoomActionForKey(key('-', 'NumpadSubtract')), 'out');
});

test('Ctrl with 0 or the keypad 0 resets', () => {
  assert.equal(zoomActionForKey(key('0', 'Digit0')), 'reset');
  assert.equal(zoomActionForKey(key('0', 'Numpad0')), 'reset');
});

test('Ctrl+Insert on the keypad with Num Lock off is still Copy', () => {
  assert.equal(zoomActionForKey(key('Insert', 'Numpad0')), null);
});

test('leaves other keys and combinations alone', () => {
  assert.equal(zoomActionForKey(key('=', 'Equal', { control: false })), null);
  assert.equal(zoomActionForKey(key('=', 'Equal', { alt: true })), null);
  assert.equal(zoomActionForKey(key('=', 'Equal', { meta: true })), null); // Cmd on a Mac still has its own menu
  assert.equal(zoomActionForKey(key('=', 'Equal', { type: 'keyUp' })), null);
  assert.equal(zoomActionForKey(key('a', 'KeyA')), null);
  assert.equal(zoomActionForKey(key('_', 'Minus', { shift: true })), null);
});

test('steps by half a level and resets to 0', () => {
  assert.equal(nextZoomLevel(0, 'in'), 0.5);
  assert.equal(nextZoomLevel(0.5, 'out'), 0);
  assert.equal(nextZoomLevel(3, 'reset'), 0);
});

test('stops at the limits instead of going past them', () => {
  assert.equal(nextZoomLevel(MAX_ZOOM_LEVEL, 'in'), MAX_ZOOM_LEVEL);
  assert.equal(nextZoomLevel(MIN_ZOOM_LEVEL, 'out'), MIN_ZOOM_LEVEL);
  assert.equal(clampZoomLevel(100), MAX_ZOOM_LEVEL);
  assert.equal(clampZoomLevel(-100), MIN_ZOOM_LEVEL);
  // The limits are 25% and 500%, the same as Chromium's.
  assert.ok(Math.abs(Math.pow(1.2, MAX_ZOOM_LEVEL) - 5) < 1e-9);
  assert.ok(Math.abs(Math.pow(1.2, MIN_ZOOM_LEVEL) - 0.25) < 1e-9);
});

test('zooming out from the top limit lands back on the usual steps', () => {
  // 500% isn't a whole number of steps, so one step out goes to the step below it rather than to a level the keys could never reach.
  assert.equal(nextZoomLevel(MAX_ZOOM_LEVEL, 'out'), 8.5);
});
