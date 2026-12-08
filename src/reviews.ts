import * as fs from 'fs';
import * as path from 'path';

/**
 * Ratings and reviews come from the Nibble Nerds website. This file only reads them. Nothing
 * about the user is sent: these are plain public requests. Whatever comes back is checked and
 * trimmed here, so a broken or hostile answer cannot put odd values on a page.
 */

export const DEFAULT_REVIEWS_URL = 'https://nibblenerds.com';
const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8_000;
const FRESH_MS = 5 * 60 * 1000;
export const PAGE_SIZE = 10;
const MAX_TEXT = 2000;

/** The website's address. UMM_REVIEWS_URL points a development copy at a local website. */
export function reviewsBaseUrl(override: string | undefined = process.env.UMM_REVIEWS_URL): string {
  const raw = (override || DEFAULT_REVIEWS_URL).replace(/\/+$/, '');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return DEFAULT_REVIEWS_URL;
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  // Reviews travel in the clear over http, so that is allowed only for a website on this computer.
  if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u.origin;
  return DEFAULT_REVIEWS_URL;
}

export interface ReviewsDeps {
  fetch: typeof fetch;
  baseUrl: string;
  /** Where the last good set of ratings is kept for when the website cannot be reached. */
  cacheFile?: string;
  now?: () => number;
}

const modIdOk = (id: unknown): id is string => typeof id === 'string' && id.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
const isRating = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 5;
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 1e9;

async function getJson(deps: ReviewsDeps, pathAndQuery: string): Promise<unknown> {
  const res = await deps.fetch(`${deps.baseUrl}${pathAndQuery}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'UnitedModManager' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`The website answered ${res.status}.`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('The answer was too large.');
  return JSON.parse(text) as unknown;
}

// ---------- ratings for the whole list ----------

function cleanSummaries(raw: unknown): Record<string, RatingSummary> {
  const out: Record<string, RatingSummary> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The ratings were not in the expected form.');
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const s = v as { average?: unknown; count?: unknown };
    if (modIdOk(id) && s && isRating(s.average) && isCount(s.count) && s.count > 0) out[id] = { average: s.average, count: s.count };
  }
  return out;
}

let memory: { at: number; value: Record<string, RatingSummary> } | undefined;

/** Forgets what was kept in memory. For tests. */
export function resetReviewsCache(): void {
  memory = undefined;
}

export async function getRatings(deps: ReviewsDeps): Promise<RatingsResult> {
  const now = (deps.now ?? Date.now)();
  if (memory && now - memory.at < FRESH_MS) return { ratings: memory.value, stale: false };
  try {
    const value = cleanSummaries(await getJson(deps, '/api/mods/summary'));
    memory = { at: now, value };
    if (deps.cacheFile) {
      try {
        fs.mkdirSync(path.dirname(deps.cacheFile), { recursive: true });
        fs.writeFileSync(deps.cacheFile, JSON.stringify({ savedAt: new Date(now).toISOString(), ratings: value }));
      } catch {
        // Not being able to save a copy only costs the offline fallback.
      }
    }
    return { ratings: value, stale: false };
  } catch {
    // Offline or the website is down: use the last copy, and say so.
    if (memory) return { ratings: memory.value, stale: true };
    if (deps.cacheFile) {
      try {
        const saved = JSON.parse(fs.readFileSync(deps.cacheFile, 'utf8')) as { ratings?: unknown; savedAt?: unknown };
        return { ratings: cleanSummaries(saved.ratings), stale: true, savedAt: typeof saved.savedAt === 'string' ? saved.savedAt : undefined };
      } catch {
        // No usable copy.
      }
    }
    return { ratings: {}, stale: true, unavailable: true };
  }
}

// ---------- one mod's reviews ----------

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const dateText = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  // The website stores UTC times as "2026-12-08 23:26:06"; make that something Date understands.
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? `${v.replace(' ', 'T')}Z` : v;
  return Number.isNaN(Date.parse(iso)) ? null : new Date(iso).toISOString();
};

function cleanReviews(raw: unknown): ReviewsPage {
  const r = raw as { summary?: { count?: unknown; average?: unknown; stars?: Record<string, unknown> }; reviews?: unknown; total?: unknown };
  if (!r || typeof r !== 'object' || !Array.isArray(r.reviews) || !r.summary || !isCount(r.total) || !isCount(r.summary.count)) {
    throw new Error('The reviews were not in the expected form.');
  }
  const stars: Record<string, number> = {};
  for (let i = 1; i <= 5; i++) stars[String(i)] = isCount(r.summary.stars?.[String(i)]) ? (r.summary.stars?.[String(i)] as number) : 0;
  const reviews: ReviewItem[] = [];
  for (const item of r.reviews.slice(0, 50) as Record<string, unknown>[]) {
    const created = dateText(item?.created);
    if (!item || !isCount(item.id) || !isRating(item.rating) || !Number.isInteger(item.rating) || !created) continue;
    reviews.push({
      id: item.id,
      username: text(item.username, 64) || 'Someone',
      rating: item.rating,
      text: text(item.text, MAX_TEXT),
      created,
      edited: dateText(item.edited),
    });
  }
  return {
    summary: { count: r.summary.count, average: isRating(r.summary.average) ? r.summary.average : null, stars },
    reviews,
    total: r.total,
  };
}

export async function getReviews(modId: unknown, offset: unknown, deps: ReviewsDeps): Promise<{ ok: true; page: ReviewsPage } | { ok: false; error: string }> {
  if (!modIdOk(modId)) return { ok: false, error: 'That is not a valid mod.' };
  const start = typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 && offset < 1e6 ? offset : 0;
  try {
    return { ok: true, page: cleanReviews(await getJson(deps, `/api/mods/${modId}/reviews?limit=${PAGE_SIZE}&offset=${start}`)) };
  } catch {
    return { ok: false, error: 'Reviews could not be loaded right now. Check your internet connection and try again.' };
  }
}
