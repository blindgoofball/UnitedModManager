import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { downloadFile } from './download';
import { extractZip } from './zip';

const execFileAsync = promisify(execFile);

/**
 * Downloading Steam Workshop items without Steam, for copies of a game that did not come from Steam
 * (GOG, the Xbox app). Many Workshop items can be downloaded by anyone, without an account and without
 * owning the game, through SteamCMD, Valve's own command-line Steam client. Whether a game allows that
 * is the game's choice; Steam answers "Access Denied" when it does not.
 */

/** Where Valve publishes SteamCMD for Windows. */
export const STEAMCMD_ZIP_URL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip';
const DETAILS_URL = 'https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/';

export interface WorkshopItemInfo {
  itemId: string;
  /** The Steam app id of the game the item is for. */
  appId: string;
  title: string;
  /** Size in bytes, as Steam reports it. */
  size: number;
  /** When the item was last updated, in seconds since 1970 (Unix time). */
  updated: number;
}

/** The date a Workshop item was last updated (Unix seconds), such as 2025-08-21. Used as its version. */
export const workshopDate = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);

/** What the install engine needs to get Workshop items. The real one is `steamCmdWorkshop`; tests pass a fake. */
export interface WorkshopDeps {
  /** Steam's public facts about items. Items Steam does not know, or that are not public, are left out. */
  details(itemIds: string[]): Promise<Map<string, WorkshopItemInfo>>;
  /** Downloads an item and returns the folder its files are in. */
  download(appId: string, itemId: string): Promise<string>;
  /** False until SteamCMD has been downloaded once, so a plan can say that it will be. */
  ready(): boolean;
}

/** Asks Steam's public web API about Workshop items. It needs no key and no account. */
export async function workshopDetails(fetchFn: typeof fetch, itemIds: string[]): Promise<Map<string, WorkshopItemInfo>> {
  const found = new Map<string, WorkshopItemInfo>();
  const ids = [...new Set(itemIds)].filter((id) => /^\d+$/.test(id));
  if (ids.length === 0) return found;
  const body = new URLSearchParams({ itemcount: String(ids.length) });
  ids.forEach((id, i) => body.set(`publishedfileids[${i}]`, id));
  const res = await fetchFn(DETAILS_URL, {
    method: 'POST',
    body,
    headers: { 'User-Agent': 'UnitedModManager' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Steam answered ${res.status} when asked about Workshop items.`);
  const json = (await res.json()) as { response?: { publishedfiledetails?: Record<string, unknown>[] } };
  for (const d of json.response?.publishedfiledetails ?? []) {
    if (d.result !== 1 || typeof d.publishedfileid !== 'string') continue; // 9 means not found or not public
    found.set(d.publishedfileid, {
      itemId: d.publishedfileid,
      appId: String(d.consumer_app_id ?? ''),
      title: typeof d.title === 'string' && d.title.trim() ? d.title.trim() : `Workshop item ${d.publishedfileid}`,
      size: Number(d.file_size) || 0,
      updated: Number(d.time_updated) || 0,
    });
  }
  return found;
}

/**
 * Reads the "Status|Subject" line printed by the signature check below. The steamcmd.exe Valve hands
 * out today is a 2013 build signed as "Valve"; the copy it updates itself to is signed as "Valve Corp.".
 */
export function isValveSignature(line: string): boolean {
  const [status, subject = ''] = line.trim().split('|');
  const parts = subject.split(/,\s*/);
  const valve = (key: string) => parts.includes(`${key}=Valve`) || parts.includes(`${key}=Valve Corp.`);
  return status === 'Valid' && valve('CN') && valve('O') && parts.includes('S=Washington') && parts.includes('C=US');
}

/** True when Windows says the file carries a valid code signature from Valve. */
export async function signedByValve(file: string): Promise<boolean> {
  // The path goes in through the environment, so no quoting can go wrong.
  const script = "$s = Get-AuthenticodeSignature -LiteralPath $env:UMM_SIGNED_FILE; '' + $s.Status + '|' + $s.SignerCertificate.Subject";
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, UMM_SIGNED_FILE: file },
      windowsHide: true,
      timeout: 60_000,
    });
    return isValveSignature(stdout);
  } catch {
    return false;
  }
}

/**
 * What SteamCMD said about one item. It does not always end a message with a new line (the next
 * message can follow on the same line), so the messages are looked for anywhere in the output.
 */
export function parseWorkshopOutput(output: string, itemId: string): { ok: true } | { ok: false; reason?: string } {
  if (!/^\d+$/.test(itemId)) return { ok: false };
  if (new RegExp(`Success\\. Downloaded item ${itemId} `).test(output)) return { ok: true };
  const failed = new RegExp(`ERROR! Download item ${itemId} failed(?: \\(([^)\\r\\n]+)\\))?`).exec(output);
  if (failed) return { ok: false, reason: failed[1] ?? 'unknown error' };
  const login = /Connecting anonymously to Steam Public\.\.\.FAILED(?: \(([^)\r\n]+)\))?/i.exec(output) ?? /^ERROR \(([^)\r\n]+)\)/m.exec(output);
  if (login) return { ok: false, reason: login[1] ?? 'could not connect to Steam' };
  return { ok: false };
}

function friendlyReason(reason: string, itemId: string): string {
  if (/access denied/i.test(reason)) return `Steam does not let anyone download Workshop item ${itemId} without signing in, so it cannot be installed this way.`;
  if (/no connection|timeout|timed out/i.test(reason)) return 'Could not connect to Steam. Check your internet connection and try again.';
  return `Steam could not download Workshop item ${itemId} (${reason}).`;
}

/** Runs SteamCMD with no window and returns everything it printed. */
function runSteamCmd(exe: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const keep = (chunk: Buffer) => {
      if (out.length < 2_000_000) out += chunk.toString('utf8');
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('SteamCMD took too long and was stopped.'));
    }, timeoutMs);
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

/**
 * The real Workshop downloader. SteamCMD lives in `dir` (the app's own folder, never the user's Steam).
 * It is downloaded from Valve the first time, and before every run it must carry Valve's signature,
 * because it updates itself and a checksum fixed in advance would not survive that.
 */
export function steamCmdWorkshop(dir: string, fetchFn: typeof fetch): WorkshopDeps {
  const exe = path.join(dir, 'steamcmd.exe');

  const ensure = async (): Promise<void> => {
    if (!fs.existsSync(exe)) {
      const zip = path.join(dir, 'steamcmd.zip');
      await downloadFile(fetchFn, STEAMCMD_ZIP_URL, zip, { maxBytes: 50 * 1024 ** 2 });
      try {
        await extractZip(zip, dir);
      } finally {
        fs.rmSync(zip, { force: true });
      }
    }
    if (!(await signedByValve(exe))) {
      fs.rmSync(exe, { force: true }); // so the next try starts from a fresh copy
      throw new Error('SteamCMD does not carry a valid signature from Valve, so it was not run.');
    }
  };

  return {
    details: (itemIds) => workshopDetails(fetchFn, itemIds),
    ready: () => fs.existsSync(exe),
    async download(appId, itemId) {
      if (!/^\d+$/.test(appId) || !/^\d+$/.test(itemId)) throw new Error('A Steam app id and Workshop item id are numbers.');
      await ensure();
      const args = ['+@ShutdownOnFailedCommand', '1', '+@NoPromptForPassword', '1', '+login', 'anonymous', '+workshop_download_item', appId, itemId, 'validate', '+quit'];
      // The very first run updates SteamCMD itself, which can end the run before the download happens.
      // So a run that says nothing about the item is tried once more.
      let result: ReturnType<typeof parseWorkshopOutput> = { ok: false };
      for (let attempt = 0; attempt < 2 && !result.ok && !result.reason; attempt++) {
        result = parseWorkshopOutput(await runSteamCmd(exe, args, 15 * 60 * 1000), itemId);
      }
      if (!result.ok) throw new Error(result.reason ? friendlyReason(result.reason, itemId) : `SteamCMD did not say whether Workshop item ${itemId} was downloaded.`);
      const folder = path.join(dir, 'steamapps', 'workshop', 'content', appId, itemId);
      if (!fs.existsSync(folder)) throw new Error(`SteamCMD said Workshop item ${itemId} was downloaded, but its folder is missing.`);
      return folder;
    },
  };
}
