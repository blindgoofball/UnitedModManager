// Updating the app itself, with a fake downloader. The point is that nothing happens without the person.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppUpdater } = require('../dist/appupdate.js');

/** A fake electron-updater. `onCheck` and `onDownload` decide what happens, emitting events as it would. */
function fake({ onCheck = async () => {}, onDownload = async () => {} } = {}) {
  const handlers = {};
  const u = {
    autoDownload: true, autoInstallOnAppQuit: true, allowPrerelease: true, allowDowngrade: true,
    calls: [],
    on: (e, f) => { handlers[e] = f; },
    emit: (e, ...a) => handlers[e]?.(...a),
    checkForUpdates: async () => { u.calls.push('check'); await onCheck(u); },
    downloadUpdate: async () => { u.calls.push('download'); await onDownload(u); },
    quitAndInstall: (...a) => u.calls.push(['install', ...a]),
  };
  return u;
}
const make = (u, changes = []) => createAppUpdater({ updater: u, version: '0.1.0', onChange: (s) => changes.push(s.phase) });

test('turns off every automatic behaviour', () => {
  const u = fake();
  make(u);
  assert.equal(u.autoDownload, false);
  assert.equal(u.autoInstallOnAppQuit, false);
  assert.equal(u.allowPrerelease, false);
  assert.equal(u.allowDowngrade, false);
});

test('running from source: nothing to update, and nothing happens', async () => {
  const a = createAppUpdater({ updater: null, version: '0.1.0' });
  assert.equal(a.state().phase, 'unsupported');
  assert.equal((await a.check()).phase, 'unsupported');
  assert.equal((await a.download()).phase, 'unsupported');
  assert.equal(a.install().phase, 'unsupported');
});

test('a check that finds nothing', async () => {
  const u = fake({ onCheck: async (x) => x.emit('update-not-available') });
  const a = make(u);
  assert.equal((await a.check()).phase, 'none');
});

test('a check with no event at all still ends', async () => {
  assert.equal((await make(fake()).check()).phase, 'none');
});

test('a check that finds a newer version offers it but downloads nothing', async () => {
  const u = fake({ onCheck: async (x) => x.emit('update-available', { version: '0.2.0' }) });
  const a = make(u);
  const s = await a.check();
  assert.deepEqual(s, { phase: 'available', current: '0.1.0', latest: '0.2.0' });
  assert.deepEqual(u.calls, ['check']);
});

test('a version that does not look like one is not offered', async () => {
  for (const bad of ['<b>x</b>', '', undefined, 5, '1.2', '9'.repeat(40)]) {
    const u = fake({ onCheck: async (x) => x.emit('update-available', { version: bad }) });
    assert.equal((await make(u).check()).phase, 'none', String(bad));
  }
});

test('a failed check says which step failed', async () => {
  const a = make(fake({ onCheck: async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED') } }));
  const s = await a.check();
  assert.equal(s.phase, 'error');
  assert.equal(s.during, 'check');
  assert.ok(!JSON.stringify(s).includes('ERR_'), 'raw error text is not passed to the page');
});

test('download only starts from an offered update', async () => {
  const u = fake();
  const a = make(u);
  assert.equal((await a.download()).phase, 'idle');
  assert.deepEqual(u.calls, []);
});

test('download reports progress, then ready', async () => {
  const u = fake({
    onCheck: async (x) => x.emit('update-available', { version: '0.2.0' }),
    onDownload: async (x) => {
      x.emit('download-progress', { percent: 12.9 });
      x.emit('download-progress', { percent: 12.2 }); // same whole number: no new message
      x.emit('download-progress', { percent: 250 });
      x.emit('download-progress', { percent: NaN });
      x.emit('update-downloaded', { version: '0.2.0' });
    },
  });
  const changes = [];
  const a = make(u, changes);
  await a.check();
  const s = await a.download();
  assert.deepEqual(s, { phase: 'ready', current: '0.1.0', latest: '0.2.0' });
  assert.deepEqual(changes, ['checking', 'available', 'downloading', 'downloading', 'downloading', 'downloading', 'ready']);
});

test('a download that ends without saying it finished is a failure, not success', async () => {
  const u = fake({ onCheck: async (x) => x.emit('update-available', { version: '0.2.0' }) });
  const a = make(u);
  await a.check();
  const s = await a.download();
  assert.equal(s.phase, 'error');
  assert.equal(s.during, 'download');
});

test('a failed download can be tried again from a new check', async () => {
  let fail = true;
  const u = fake({
    onCheck: async (x) => x.emit('update-available', { version: '0.2.0' }),
    onDownload: async (x) => { if (fail) throw new Error('boom'); x.emit('update-downloaded', { version: '0.2.0' }); },
  });
  const a = make(u);
  await a.check();
  assert.equal((await a.download()).phase, 'error');
  fail = false;
  await a.check();
  assert.equal((await a.download()).phase, 'ready');
});

test('install only happens once a download is ready, and only when asked', async () => {
  const u = fake({
    onCheck: async (x) => x.emit('update-available', { version: '0.2.0' }),
    onDownload: async (x) => x.emit('update-downloaded', { version: '0.2.0' }),
  });
  const a = make(u);
  a.install();
  await a.check();
  a.install();
  assert.ok(!u.calls.some((c) => Array.isArray(c)), 'no install before the download');
  await a.download();
  assert.ok(!u.calls.some((c) => Array.isArray(c)), 'a finished download does not install by itself');
  a.install();
  assert.deepEqual(u.calls.at(-1), ['install', true, true]);
});

test('a second check while one is running, or after a download, does nothing', async () => {
  let release;
  const u = fake({ onCheck: () => new Promise((r) => (release = r)) });
  const a = make(u);
  const first = a.check();
  await a.check();
  assert.deepEqual(u.calls, ['check']);
  release();
  await first;

  const v = fake({
    onCheck: async (x) => x.emit('update-available', { version: '0.2.0' }),
    onDownload: async (x) => x.emit('update-downloaded', { version: '0.2.0' }),
  });
  const b = make(v);
  await b.check();
  await b.download();
  await b.check();
  assert.equal(b.state().phase, 'ready', 'a downloaded update is not forgotten');
});
