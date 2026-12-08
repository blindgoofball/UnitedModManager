// Signing in and keeping the sign-in, with a fake website and a fake secure storage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccountStore } = require('../dist/account.js');

const BASE = 'https://site.test';
const TOKEN = 'a1b2c3d4'.repeat(8); // 64 characters, like the website's tokens
const PASSWORD = 'correct horse battery staple';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'umm-acct-'));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** A secure storage that scrambles reversibly, and can be switched off or made to fail. */
const secure = (over = {}) => ({
  available: () => true,
  encrypt: (t) => Buffer.from([...Buffer.from(t, 'utf8')].map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString('utf8'),
  ...over,
});

/** A fake website. `me` decides what /api/mods/me says. */
function site({ me = () => json({ username: 'alice', admin: false }), auth } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    if (u === `${BASE}/authenticate`) {
      if (auth) return auth(JSON.parse(init.body));
      const b = JSON.parse(init.body);
      return b.password === PASSWORD ? json({ result: TOKEN, username: 'Alice' }) : json({ result: 'invalid' }, 401);
    }
    if (u === `${BASE}/api/mods/me`) return me(init);
    return json({}, 404);
  };
  return { f, calls };
}
const make = (s, over = {}) => {
  const dir = tmp();
  const file = path.join(dir, 'account.json');
  return { store: createAccountStore({ fetch: s.f, baseUrl: BASE, file, secure: secure(), ...over }), file, dir };
};

test('signing in keeps the token encrypted, and never the password', async () => {
  const s = site();
  const { store, file } = make(s);
  const res = await store.signIn(' alice ', PASSWORD);
  assert.equal(res.ok, true);
  assert.equal(res.account.username, 'alice', 'the name comes from the website\'s own check');
  assert.equal(res.account.remembered, true);
  assert.equal(store.token(), TOKEN);

  const saved = fs.readFileSync(file, 'utf8');
  assert.ok(!saved.includes(TOKEN), 'the token is not written in the clear');
  assert.ok(!saved.includes(PASSWORD), 'the password is never written');
  // The password went to the sign-in address and nowhere else.
  assert.deepEqual(s.calls.filter((c) => c.body?.includes(PASSWORD)).map((c) => c.url), [`${BASE}/authenticate`]);
  assert.equal(JSON.parse(s.calls[0].body).username, 'alice', 'spaces around the name are dropped');
  assert.equal(s.calls[1].headers.Authorization, `Bearer ${TOKEN}`, 'the token goes in a header, not the address');
  assert.ok(!s.calls.some((c) => c.url.includes(TOKEN)));
});

test('a saved sign-in comes back after a restart, and is checked with the website', async () => {
  const s = site({ me: () => json({ username: 'alice', admin: true }) });
  const a = make(s);
  await a.store.signIn('alice', PASSWORD);

  const b = createAccountStore({ fetch: s.f, baseUrl: BASE, file: a.file, secure: secure() });
  b.load();
  assert.equal(b.token(), TOKEN);
  const st = await b.status();
  assert.equal(st.signedIn, true);
  assert.equal(st.admin, true);
  assert.equal(st.unverified, undefined);
});

test('an admin account is reported as one, and an ordinary account is not', async () => {
  let admin = true;
  const s = site({ me: () => json({ username: 'alice', admin }) });
  const { store } = make(s);
  assert.equal((await store.signIn('alice', PASSWORD)).account.admin, true);
  admin = false;
  assert.equal((await store.status()).admin, false);
});

test('a wrong password or a broken answer does not sign anyone in', async () => {
  const { store, file } = make(site());
  const wrong = await store.signIn('alice', 'nope');
  assert.deepEqual(wrong, { ok: false, error: 'That user name and password did not work.' });
  assert.equal(store.token(), undefined);
  assert.equal(fs.existsSync(file), false);

  for (const [auth, expected] of [
    [() => json({ result: 'short', username: 'x' }), /could not read/],
    [() => json({ result: TOKEN }), /could not read/],
    [() => json('not an object'), /could not read/],
    [() => new Response('<html>', { status: 200 }), /could not read/],
    [() => json({}, 429), /Too many tries/],
    [() => json({}, 500), /had a problem/],
    [() => { throw new Error('offline'); }, /Could not reach/],
  ]) {
    const r = make(site({ auth })).store;
    const res = await r.signIn('alice', PASSWORD);
    assert.equal(res.ok, false);
    assert.match(res.error, expected);
    assert.equal(r.token(), undefined);
  }
});

test('empty or silly input never reaches the website', async () => {
  const s = site();
  const { store } = make(s);
  for (const [u, p] of [['', 'x'], ['  ', 'x'], ['alice', ''], [null, 'x'], ['alice', 5], ['a'.repeat(201), 'x'], ['alice', 'p'.repeat(501)]]) {
    assert.equal((await store.signIn(u, p)).ok, false);
  }
  assert.equal(s.calls.length, 0);
});

test('when the website stops accepting the token, the sign-in is forgotten and the saved file removed', async () => {
  let reject = false;
  const s = site({ me: () => (reject ? json({ error: 'invalid' }, 401) : json({ username: 'alice', admin: false })) });
  const { store, file } = make(s);
  await store.signIn('alice', PASSWORD);
  assert.equal(fs.existsSync(file), true);
  reject = true; // as after a password reset
  const st = await store.status();
  assert.equal(st.signedIn, false);
  assert.equal(st.expired, true);
  assert.equal(store.token(), undefined);
  assert.equal(fs.existsSync(file), false);
});

test('offline: the sign-in is kept and marked as not confirmed', async () => {
  let down = false;
  const s = site({ me: () => { if (down) throw new Error('offline'); return json({ username: 'alice', admin: false }); } });
  const { store } = make(s);
  await store.signIn('alice', PASSWORD);
  down = true;
  const st = await store.status();
  assert.equal(st.signedIn, true);
  assert.equal(st.unverified, true);
  assert.equal(st.username, 'alice');
  assert.equal(store.token(), TOKEN, 'a dropped connection must not sign anyone out');
});

test('without secure storage the sign-in lasts only while the app runs', async () => {
  const { store, file } = make(site(), { secure: secure({ available: () => false }) });
  const res = await store.signIn('alice', PASSWORD);
  assert.equal(res.ok, true);
  assert.equal(res.account.remembered, false);
  assert.equal(fs.existsSync(file), false, 'nothing is written unencrypted');
  assert.equal(store.token(), TOKEN);
});

test('a saved sign-in that cannot be read is ignored', async () => {
  const s = site();
  const a = make(s);
  await a.store.signIn('alice', PASSWORD);
  const fresh = (over) => { const st = createAccountStore({ fetch: s.f, baseUrl: BASE, file: a.file, secure: secure(over) }); st.load(); return st; };
  assert.equal(fresh({ decrypt: () => { throw new Error('different person or computer'); } }).token(), undefined);
  assert.equal(fresh({ decrypt: () => 'not a token' }).token(), undefined);
  assert.equal(fresh({ available: () => false }).token(), undefined);
  fs.writeFileSync(a.file, 'garbage');
  assert.equal(fresh({}).token(), undefined);
  fs.rmSync(a.file);
  assert.equal(fresh({}).token(), undefined);
});

test('signing out forgets everything', async () => {
  const { store, file } = make(site());
  await store.signIn('alice', PASSWORD);
  store.signOut();
  assert.equal(store.token(), undefined);
  assert.equal(fs.existsSync(file), false);
  const st = await store.status();
  assert.deepEqual([st.signedIn, st.expired], [false, undefined]);
  assert.equal(st.registerUrl, `${BASE}/register`);
});
