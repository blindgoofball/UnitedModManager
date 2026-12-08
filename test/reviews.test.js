// Reading ratings and reviews from the website, with a fake network and a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rv = require('../dist/reviews.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'umm-rv-'));
const BASE = 'https://site.test';
const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
/** A fetch that records what it was asked for and answers from `handler`. */
function fake(handler) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url));
  };
  return { f, calls };
}
const deps = (f, over = {}) => ({ fetch: f, baseUrl: BASE, ...over });

test('the website address is https, or http only for this computer', () => {
  assert.equal(rv.reviewsBaseUrl(undefined), 'https://nibblenerds.com');
  assert.equal(rv.reviewsBaseUrl('https://example.org/'), 'https://example.org');
  assert.equal(rv.reviewsBaseUrl('http://localhost:5000'), 'http://localhost:5000');
  assert.equal(rv.reviewsBaseUrl('http://127.0.0.1:5000/'), 'http://127.0.0.1:5000');
  assert.equal(rv.reviewsBaseUrl('http://evil.example.org'), 'https://nibblenerds.com', 'plain http to another host is refused');
  assert.equal(rv.reviewsBaseUrl('javascript:alert(1)'), 'https://nibblenerds.com');
  assert.equal(rv.reviewsBaseUrl('not a url'), 'https://nibblenerds.com');
});

test('ratings are read, cleaned, and sent no user details', async () => {
  rv.resetReviewsCache();
  const { f, calls } = fake(() => json({ 'good-mod': { average: 4.5, count: 12 }, 'Bad Id': { average: 5, count: 1 }, 'odd-one': { average: 9, count: 2 }, 'zero-one': { average: 3, count: 0 }, 'text-one': { average: '5', count: 1 } }));
  const res = await rv.getRatings(deps(f));
  assert.deepEqual(res, { ratings: { 'good-mod': { average: 4.5, count: 12 } }, stale: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/mods/summary`);
  assert.equal(calls[0].init.headers.Authorization, undefined, 'reading needs no token');
});

test('ratings are kept for a few minutes, then asked for again', async () => {
  rv.resetReviewsCache();
  let t = 1_000_000;
  const { f, calls } = fake(() => json({ a: { average: 3, count: 1 } }));
  const d = deps(f, { now: () => t });
  await rv.getRatings(d);
  t += 60_000;
  await rv.getRatings(d);
  assert.equal(calls.length, 1, 'still fresh');
  t += 10 * 60_000;
  await rv.getRatings(d);
  assert.equal(calls.length, 2);
});

test('offline: the last copy is used and marked old, from memory or from disk', async () => {
  rv.resetReviewsCache();
  const dir = tmp();
  const cacheFile = path.join(dir, 'ratings-cache.json');
  let t = 1_000_000;
  const good = fake(() => json({ a: { average: 4, count: 2 } }));
  await rv.getRatings(deps(good.f, { cacheFile, now: () => t }));

  const down = fake(() => { throw new Error('offline'); });
  t += 10 * 60_000;
  const fromMemory = await rv.getRatings(deps(down.f, { cacheFile, now: () => t }));
  assert.deepEqual(fromMemory, { ratings: { a: { average: 4, count: 2 } }, stale: true });

  rv.resetReviewsCache(); // as after restarting the app
  const fromDisk = await rv.getRatings(deps(down.f, { cacheFile, now: () => t }));
  assert.equal(fromDisk.stale, true);
  assert.deepEqual(fromDisk.ratings, { a: { average: 4, count: 2 } });
  assert.ok(fromDisk.savedAt);

  rv.resetReviewsCache();
  const nothing = await rv.getRatings(deps(down.f, { cacheFile: path.join(dir, 'missing.json'), now: () => t }));
  assert.deepEqual(nothing, { ratings: {}, stale: true, unavailable: true });
});

test('a damaged or oversized answer is not trusted', async () => {
  for (const body of ['<html>nope</html>', '[1,2]', 'null', 'x'.repeat(2 * 1024 * 1024)]) {
    rv.resetReviewsCache();
    const res = await rv.getRatings(deps(fake(() => json(body)).f));
    assert.equal(res.unavailable, true, body.slice(0, 20));
  }
  rv.resetReviewsCache();
  assert.equal((await rv.getRatings(deps(fake(() => json({}, 500)).f))).unavailable, true);
});

const goodPage = () => ({
  summary: { count: 3, average: 4.33, stars: { 1: 0, 2: 0, 3: 1, 4: 0, 5: 2 } },
  reviews: [
    { id: 7, modId: 'm', username: 'alice', rating: 5, text: 'Great', created: '2026-12-08 23:26:06', edited: null },
    { id: 6, modId: 'm', username: 'bob', rating: 3, text: '', created: '2026-12-07 10:00:00', edited: '2026-12-08 01:02:03' },
  ],
  total: 3,
});

test('reviews are read with their page, and times become real dates', async () => {
  const { f, calls } = fake(() => json(goodPage()));
  const res = await rv.getReviews('united-minecraft', 10, deps(f));
  assert.equal(res.ok, true);
  assert.equal(calls[0].url, `${BASE}/api/mods/united-minecraft/reviews?limit=10&offset=10`);
  assert.equal(res.page.total, 3);
  assert.equal(res.page.summary.average, 4.33);
  assert.equal(res.page.reviews[0].created, '2026-12-08T23:26:06.000Z', 'the website\'s UTC time is read as UTC');
  assert.equal(res.page.reviews[1].edited, '2026-12-08T01:02:03.000Z');
  assert.equal(res.page.reviews[1].text, '');
});

test('review text stays plain text, and odd entries are dropped, not shown', async () => {
  const page = goodPage();
  page.reviews[0].text = '<img src=x onerror=alert(1)>' + 'y'.repeat(5000);
  page.reviews.push({ id: 'x', rating: 5, created: '2026-01-01 00:00:00' }, { id: 1, rating: 9, created: '2026-01-01 00:00:00' }, { id: 2, rating: 4, created: 'yesterday' }, null, 'str');
  const res = await rv.getReviews('m', 0, deps(fake(() => json(page)).f));
  assert.equal(res.ok, true);
  assert.equal(res.page.reviews.length, 2, 'only the two good ones remain');
  assert.equal(res.page.reviews[0].text.length, 2000, 'long text is cut');
  assert.ok(res.page.reviews[0].text.startsWith('<img'), 'markup is left as text for the page to show as text');
});

test('reviews: a bad mod id never reaches the network, and failures give a plain message', async () => {
  const { f, calls } = fake(() => json(goodPage()));
  for (const bad of ['', 'Bad Id', '../x', 'a/b', 5, null, 'x'.repeat(65)]) {
    const res = await rv.getReviews(bad, 0, deps(f));
    assert.equal(res.ok, false);
  }
  assert.equal(calls.length, 0);
  // A bad offset falls back to the start.
  await rv.getReviews('m', -5, deps(f));
  assert.match(calls[0].url, /offset=0$/);
  const down = await rv.getReviews('m', 0, deps(fake(() => json({}, 503)).f));
  assert.equal(down.ok, false);
  assert.match(down.error, /could not be loaded/);
  const broken = await rv.getReviews('m', 0, deps(fake(() => json({ nope: true })).f));
  assert.equal(broken.ok, false);
});

// ---------- writing ----------
const writeDeps = (f, token = 'tok'.repeat(20)) => {
  const state = { expired: 0 };
  return { state, deps: { fetch: f, baseUrl: BASE, token: () => token ?? undefined, expire: () => { state.expired++; token = undefined; } } };
};
const reviewJson = { id: 3, modId: 'm', username: 'alice', rating: 4, text: 'ok', created: '2026-12-08 23:26:06', edited: null };

test('writing: the token goes in a header, the body is what was typed, and the answer is cleaned', async () => {
  const { f, calls } = fake(() => json({ review: reviewJson }));
  const { deps: d } = writeDeps(f);
  const res = await rv.setMyReview('united-minecraft', 4, '  Works well  ', d);
  assert.equal(res.ok, true);
  assert.equal(res.review.rating, 4);
  assert.equal(calls[0].url, `${BASE}/api/mods/united-minecraft/review`);
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${'tok'.repeat(20)}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { rating: 4, text: 'Works well' });
  assert.ok(!calls[0].url.includes('tok'), 'never in the address');
});

test('writing: nothing is sent without a sign-in, or with input the website would refuse', async () => {
  const { f, calls } = fake(() => json({ review: reviewJson }));
  const { deps: signedOut } = writeDeps(f, null);
  for (const run of [
    () => rv.setMyReview('m', 4, 'x', signedOut), () => rv.getMyReview('m', signedOut), () => rv.deleteMyReview('m', signedOut), () => rv.adminDeleteReview('m', 3, signedOut),
  ]) {
    const r = await run();
    assert.equal(r.ok, false);
    assert.equal(r.signedOut, true);
  }
  const { deps: d } = writeDeps(f);
  for (const bad of [0, 6, 2.5, '4', null, NaN, true]) assert.equal((await rv.setMyReview('m', bad, '', d)).ok, false, String(bad));
  assert.equal((await rv.setMyReview('m', 4, 'x'.repeat(2001), d)).ok, false);
  assert.equal((await rv.setMyReview('Bad Id', 4, '', d)).ok, false);
  assert.equal((await rv.deleteMyReview('../x', d)).ok, false);
  for (const bad of [0, -1, 1.5, '3', null]) assert.equal((await rv.adminDeleteReview('m', bad, d)).ok, false, String(bad));
  assert.equal(calls.length, 0);
});

test('writing: text is optional', async () => {
  const { f, calls } = fake(() => json({ review: { ...reviewJson, text: '' } }));
  const res = await rv.setMyReview('m', 5, undefined, writeDeps(f).deps);
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[0].init.body), { rating: 5, text: '' });
});

test('writing: a rejected token signs the app out, and says so', async () => {
  const { f } = fake(() => json({ error: 'invalid' }, 401));
  const { deps: d, state } = writeDeps(f);
  const res = await rv.setMyReview('m', 4, '', d);
  assert.deepEqual([res.ok, res.signedOut], [false, true]);
  assert.equal(state.expired, 1);
});

test('writing: plain-words messages for slow-down, offline, bad input and server trouble', async () => {
  const run = async (handler) => rv.setMyReview('m', 4, '', writeDeps(fake(handler).f).deps);
  assert.match((await run(() => json({ error: 'slow_down' }, 429))).error, /lot of changes/);
  assert.match((await run(() => { throw new Error('offline'); })).error, /Could not reach/);
  assert.equal((await run(() => json({ error: 'bad_request', message: 'The rating must be a whole number from 1 to 5.' }, 400))).error, 'The rating must be a whole number from 1 to 5.');
  assert.match((await run(() => json({ error: 'bad_request', message: 'x'.repeat(500) }, 400))).error, /could not be done/, 'a long server message is not shown');
  assert.match((await run(() => json({}, 500))).error, /could not be done/);
  assert.match((await run(() => json({ review: { id: 'x' } }))).error, /could not read/);
});

test('reading and deleting your own review', async () => {
  const mine = fake(() => json({ review: reviewJson }));
  assert.equal((await rv.getMyReview('m', writeDeps(mine.f).deps)).review.username, 'alice');
  assert.equal(mine.calls[0].init.method, 'GET');
  const none = fake(() => json({ review: null }));
  assert.deepEqual(await rv.getMyReview('m', writeDeps(none.f).deps), { ok: true, review: null });

  const del = fake(() => json({ deleted: true }));
  assert.equal((await rv.deleteMyReview('m', writeDeps(del.f).deps)).ok, true);
  assert.equal(del.calls[0].init.method, 'DELETE');
  assert.equal(del.calls[0].url, `${BASE}/api/mods/m/review`);
});

test('an admin deleting another person\'s review', async () => {
  const ok = fake(() => json({ deleted: true }));
  assert.equal((await rv.adminDeleteReview('m', 9, writeDeps(ok.f).deps)).ok, true);
  assert.equal(ok.calls[0].url, `${BASE}/api/mods/m/reviews/9`);
  assert.equal((await rv.adminDeleteReview('m', 9, writeDeps(fake(() => json({}, 404)).f).deps)).ok, true, 'already gone is fine');
  const refused = await rv.adminDeleteReview('m', 9, writeDeps(fake(() => json({ error: 'forbidden' }, 403)).f).deps);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /not allowed/);
});
