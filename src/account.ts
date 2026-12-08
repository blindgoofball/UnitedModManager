import * as fs from 'fs';
import * as path from 'path';

/**
 * The person's Nibble Nerds account, used to write reviews. The password is sent once, to the
 * website's own sign-in address, and is never kept, logged or shown again. What the website
 * gives back is a token, kept encrypted with the operating system's secure storage (on
 * Windows, tied to this person's own sign-in). The page itself never sees the token: it is only
 * told the user name and whether this is an admin. If secure storage is not available, the token
 * is kept in memory only, and the person signs in again each time the app starts.
 */

export interface AccountDeps {
  fetch: typeof fetch;
  baseUrl: string;
  /** Where the encrypted token is kept. */
  file: string;
  /** The operating system's secure storage. Injected so tests do not need a real one. */
  secure: { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string };
}

const TIMEOUT_MS = 10_000;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,200}$/;

export interface AccountStore {
  /** Reads what an earlier run saved. Call once at startup. */
  load(): void;
  signIn(username: unknown, password: unknown): Promise<{ ok: true; account: AccountInfo } | { ok: false; error: string }>;
  signOut(): void;
  /** Who is signed in, checked with the website when it can be reached. */
  status(): Promise<AccountInfo>;
  /** The token, for calls that need it. Never sent to the page. */
  token(): string | undefined;
  /** Forget the sign-in because the website no longer accepts the token. */
  expire(): void;
}

export function createAccountStore(deps: AccountDeps): AccountStore {
  let token: string | undefined;
  let username: string | undefined;
  let admin = false;
  let expired = false;
  let remembered = false;

  const links = () => ({ registerUrl: `${deps.baseUrl}/register`, forgotUrl: `${deps.baseUrl}/forgot-password` });
  const signedOut = (): AccountInfo => ({ signedIn: false, expired: expired || undefined, ...links() });
  const clearFile = (): void => fs.rmSync(deps.file, { force: true });

  function persist(): void {
    remembered = false;
    if (!token || !username || !deps.secure.available()) return;
    try {
      fs.mkdirSync(path.dirname(deps.file), { recursive: true });
      const tmp = `${deps.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ username, token: deps.secure.encrypt(token).toString('base64') }), { mode: 0o600 });
      fs.renameSync(tmp, deps.file);
      remembered = true;
    } catch {
      // Not being able to save only means signing in again next time.
    }
  }

  const info = (extra: Partial<AccountInfo> = {}): AccountInfo => ({ signedIn: true, username, admin, remembered, ...links(), ...extra });

  async function whoAmI(): Promise<'ok' | 'rejected' | 'unreachable'> {
    try {
      const res = await deps.fetch(`${deps.baseUrl}/api/mods/me`, {
        headers: { Accept: 'application/json', 'User-Agent': 'UnitedModManager', Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 401) return 'rejected';
      if (!res.ok) return 'unreachable';
      const body = (await res.json()) as { username?: unknown; admin?: unknown };
      if (typeof body.username !== 'string' || !body.username) return 'unreachable';
      username = body.username.slice(0, 64);
      admin = body.admin === true;
      return 'ok';
    } catch {
      return 'unreachable';
    }
  }

  const store: AccountStore = {
    load() {
      try {
        const saved = JSON.parse(fs.readFileSync(deps.file, 'utf8')) as { username?: unknown; token?: unknown };
        if (typeof saved.username !== 'string' || typeof saved.token !== 'string' || !deps.secure.available()) return;
        const t = deps.secure.decrypt(Buffer.from(saved.token, 'base64'));
        if (!TOKEN_SHAPE.test(t)) return;
        token = t;
        username = saved.username.slice(0, 64);
        remembered = true;
      } catch {
        // No saved sign-in, or one that cannot be read (for example, from another computer or person): start signed out.
      }
    },

    async signIn(user, password) {
      if (typeof user !== 'string' || typeof password !== 'string' || !user.trim() || !password || user.length > 200 || password.length > 500) {
        return { ok: false, error: 'Type your user name and password.' };
      }
      let res: Response;
      try {
        res = await deps.fetch(`${deps.baseUrl}/authenticate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'UnitedModManager' },
          body: JSON.stringify({ username: user.trim(), password }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        return { ok: false, error: 'Could not reach the website. Check your internet connection and try again.' };
      }
      if (res.status === 401) return { ok: false, error: 'That user name and password did not work.' };
      if (res.status === 429) return { ok: false, error: 'Too many tries. Wait a few minutes and try again.' };
      if (!res.ok) return { ok: false, error: 'The website had a problem. Try again in a little while.' };
      let body: { result?: unknown; username?: unknown };
      try {
        body = (await res.json()) as typeof body;
      } catch {
        return { ok: false, error: 'The website gave an answer this app could not read.' };
      }
      if (typeof body.result !== 'string' || !TOKEN_SHAPE.test(body.result) || typeof body.username !== 'string' || !body.username) {
        return { ok: false, error: 'The website gave an answer this app could not read.' };
      }
      token = body.result;
      username = body.username.slice(0, 64);
      admin = false;
      expired = false;
      persist();
      await whoAmI(); // learns whether this is an admin; failing to ask does not undo the sign-in
      return { ok: true, account: info() };
    },

    signOut() {
      token = undefined;
      username = undefined;
      admin = false;
      expired = false;
      remembered = false;
      clearFile();
    },

    async status() {
      if (!token) return signedOut();
      const answer = await whoAmI();
      if (answer === 'rejected') {
        store.expire();
        return signedOut();
      }
      return info(answer === 'unreachable' ? { unverified: true } : {});
    },

    token: () => token,

    expire() {
      token = undefined;
      username = undefined;
      admin = false;
      remembered = false;
      expired = true;
      clearFile();
    },
  };
  return store;
}
