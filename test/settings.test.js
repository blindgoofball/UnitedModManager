// The settings file: the zoom level has to survive the game-folder writes and the other way round.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readSettings, writeSettings, saveZoomLevel } = require('../dist/settings.js');
const { MAX_ZOOM_LEVEL } = require('../dist/zoom.js');

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umm-settings-'));
  return path.join(dir, 'settings.json');
}

// The same read, change, write the game-folder buttons do in main.ts.
function chooseFolder(file, gameId, folder) {
  const settings = readSettings(file);
  settings.manualGames[gameId] = folder;
  writeSettings(file, settings);
}

test('a zoom level saved before choosing a game folder is kept', () => {
  const file = tempFile();
  saveZoomLevel(file, 2);
  chooseFolder(file, 'rimworld', 'D:\\Games\\RimWorld');
  assert.deepEqual(readSettings(file), { manualGames: { rimworld: 'D:\\Games\\RimWorld' }, zoomLevel: 2 });
});

test('saving the zoom level keeps a game folder chosen earlier', () => {
  const file = tempFile();
  chooseFolder(file, 'rimworld', 'D:\\Games\\RimWorld');
  saveZoomLevel(file, -1);
  assert.deepEqual(readSettings(file), { manualGames: { rimworld: 'D:\\Games\\RimWorld' }, zoomLevel: -1 });
});

test('a zoom level that is not a number is ignored, and one past the limit is brought back', () => {
  const file = tempFile();
  for (const bad of ['2', null, true, [], {}]) {
    fs.writeFileSync(file, JSON.stringify({ manualGames: {}, zoomLevel: bad }));
    assert.equal(readSettings(file).zoomLevel, undefined, JSON.stringify(bad));
  }
  fs.writeFileSync(file, JSON.stringify({ manualGames: {}, zoomLevel: 99 }));
  assert.equal(readSettings(file).zoomLevel, MAX_ZOOM_LEVEL);
});

test('settings from before zoom was saved still read the same', () => {
  const file = tempFile();
  fs.writeFileSync(file, JSON.stringify({ manualGames: { rimworld: 'D:\\Games\\RimWorld' } }));
  assert.deepEqual(readSettings(file), { manualGames: { rimworld: 'D:\\Games\\RimWorld' } });
});
