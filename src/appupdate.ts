/**
 * Updating the app itself (not the mods). This is only the decision-making: the real downloader is
 * electron-updater, handed in as `updater` so tests can use a fake one.
 *
 * Nothing happens without the person: a check only looks, a download starts only when they ask, and the
 * app restarts only when they ask. Once a download has finished the new version is NOT installed behind
 * their back when they quit; they choose when.
 */

/** The parts of electron-updater's autoUpdater that are used here. */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,30})?$/;

/** A version from the update feed, only if it looks like one; it ends up on screen. */
function cleanVersion(v: unknown): string | undefined {
  return typeof v === 'string' && VERSION.test(v) ? v : undefined;
}

export interface AppUpdater {
  state(): AppUpdateState;
  /** Look for a newer version. Does nothing if a check or download is already going. */
  check(): Promise<AppUpdateState>;
  /** Download the version found by check(). Does nothing unless one was found. */
  download(): Promise<AppUpdateState>;
  /** Close the app and install the downloaded version. Does nothing unless one is ready. */
  install(): AppUpdateState;
}

export function createAppUpdater(opts: {
  updater: UpdaterLike | null; // null when not installed (running from source): there is nothing to update
  version: string;
  onChange?: (s: AppUpdateState) => void;
  /** Where the real reason for a failure goes (a log, not the page). */
  log?: (err: unknown) => void;
}): AppUpdater {
  const { updater, version } = opts;
  let s: AppUpdateState = updater
    ? { phase: 'idle', current: version }
    : { phase: 'unsupported', current: version };
  const set = (next: AppUpdateState): AppUpdateState => {
    s = next;
    opts.onChange?.(s);
    return s;
  };
  const phase = (): AppUpdateState['phase'] => s.phase; // a function, so TypeScript re-reads it after an await
  // What a failure looks like, remembering which step failed so the page can say so.
  const fail = (during: 'check' | 'download'): AppUpdateState =>
    set({ phase: 'error', current: version, during, latest: s.latest });

  if (updater) {
    updater.autoDownload = false; // never download without being asked
    updater.autoInstallOnAppQuit = false; // never install behind the person's back
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;

    updater.on('update-available', (info: { version?: unknown }) => {
      const latest = cleanVersion(info?.version);
      // A version we cannot read is not offered: the page would have nothing honest to say about it.
      set(latest ? { phase: 'available', current: version, latest } : { phase: 'none', current: version });
    });
    updater.on('update-not-available', () => set({ phase: 'none', current: version }));
    updater.on('download-progress', (p: { percent?: unknown }) => {
      if (s.phase !== 'downloading') return;
      const pct = typeof p?.percent === 'number' && Number.isFinite(p.percent) ? Math.max(0, Math.min(100, Math.floor(p.percent))) : 0;
      if (pct !== s.percent) set({ ...s, percent: pct });
    });
    updater.on('update-downloaded', (info: { version?: unknown }) => {
      set({ phase: 'ready', current: version, latest: cleanVersion(info?.version) ?? s.latest });
    });
    // Failures also come back as rejected promises below; this only keeps one from going unhandled.
    updater.on('error', (err: unknown) => opts.log?.(err));
  }

  return {
    state: () => s,

    async check() {
      if (!updater || s.phase === 'checking' || s.phase === 'downloading' || s.phase === 'ready') return s;
      set({ phase: 'checking', current: version });
      try {
        await updater.checkForUpdates();
        if (phase() === 'checking') set({ phase: 'none', current: version }); // no event said otherwise
      } catch (err) {
        opts.log?.(err);
        if (phase() === 'checking') fail('check');
      }
      return s;
    },

    async download() {
      if (!updater || s.phase !== 'available') return s;
      set({ phase: 'downloading', current: version, latest: s.latest, percent: 0 });
      try {
        await updater.downloadUpdate();
        if (phase() === 'downloading') fail('download');
      } catch (err) {
        opts.log?.(err);
        if (phase() === 'downloading') fail('download');
      }
      return s;
    },

    install() {
      if (!updater || s.phase !== 'ready') return s;
      // Silent: the person already chose to update; the wizard would ask them everything a second time.
      updater.quitAndInstall(true, true);
      return s;
    },
  };
}
