// NOTE: this file must stay a plain script (no import/export). The sandboxed
// renderer has no CommonJS `exports`, so a compiled module would fail to load.
// Shared types live in ../types.d.ts as globals.

type ViewName = 'home' | 'library' | 'browse' | 'detail' | 'install' | 'submit' | 'account';
type Child = Node | string | null | undefined | false;

interface ShowOptions {
  modId?: string;
  from?: ViewName;
  /** data-key of the control to focus once the view is ready (used when coming back). */
  focusKey?: string;
  /** data-key of the control that opened a detail page, so Back can return to it. */
  openerKey?: string;
  force?: boolean;
  /** For the install page: how to install, for which game version, or remove instead. */
  methodId?: string;
  gameVersion?: string;
  remove?: boolean;
  /** A short result to announce along with the page (for example "Folder set for RimWorld."). */
  message?: string;
}

const mainEl = document.getElementById('main') as HTMLElement;
const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('nav button[data-view]'));
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' });

let current: { view: ViewName; from?: ViewName } = { view: 'home' };
let renderToken = 0; // lets a slow load be ignored if the user has already moved on
let catalog: ModSummary[] = [];
let updatesAvailable = 0;
let ratings: Record<string, RatingSummary> = {};

/** "4.5 out of 5, from 12 ratings", or "Not rated yet". Plain words, so a screen reader reads it as is. */
function ratingText(s: RatingSummary | undefined): string {
  if (!s || s.count === 0) return 'Not rated yet';
  return `Rated ${s.average.toFixed(1)} out of 5, from ${plural(s.count, 'rating', 'ratings')}`;
}

/** Stars for the eye. Hidden from screen readers, because the words beside them say the same thing. */
function starsEl(rating: number): HTMLElement {
  const whole = Math.round(rating);
  return el('span', { class: 'stars', 'aria-hidden': 'true' }, '★'.repeat(whole) + '☆'.repeat(5 - whole));
}

// ---------- small helpers ----------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, v);
  for (const c of children) if (c) e.append(c);
  return e;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function timeEl(iso: string): HTMLTimeElement {
  return el('time', { datetime: iso }, dateFormat.format(new Date(iso)));
}

function focusKey(key: string | undefined): boolean {
  if (!key) return false;
  const target = mainEl.querySelector<HTMLElement>(`[data-key="${key}"]`);
  target?.focus();
  return !!target;
}

function actionButton(label: string, key: string, onClick: () => void, ariaLabel?: string): HTMLButtonElement {
  const b = el('button', { type: 'button', class: 'action', 'data-key': key, 'aria-label': ariaLabel }, label);
  b.addEventListener('click', onClick);
  return b;
}

/** Replaces the page with a heading, a live status line and an empty body. */
function skeleton(title: string, before?: Node) {
  const h1 = el('h1', { tabindex: '-1' }, title);
  const status = el('p', { role: 'status', class: 'status' });
  const body = el('div');
  mainEl.replaceChildren(...(before ? [before] : []), h1, status, body);
  document.title = `${title} – United Mod Manager`;
  h1.focus();
  return { h1, status, body };
}

function renderNav(): void {
  const active = current.view === 'detail' || current.view === 'install' ? current.from : current.view;
  for (const b of navButtons) {
    if (b.dataset.view === active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  const lib = navButtons.find((b) => b.dataset.view === 'library');
  if (lib) {
    lib.replaceChildren('Library');
    // The space matters: without it a screen reader reads "Library1 update".
    if (updatesAvailable > 0) lib.append(' ', el('span', { class: 'badge' }, plural(updatesAvailable, 'update', 'updates')));
  }
}

function openDetail(modId: string, from: ViewName, openerKey: string): void {
  void show('detail', { modId, from, openerKey });
}

function detailButton(mod: { id: string; name: string }, from: ViewName): HTMLButtonElement {
  const key = `open-${mod.id}`;
  return actionButton('View details', key, () => openDetail(mod.id, from, key), `View details for ${mod.name}`);
}

// ---------- Updating the app itself ----------

let appUpdate: AppUpdateState | null = null;
let appUpdateBox: HTMLElement | null = null; // the section on the Home page, while it is showing
let appUpdateAsked = false; // did the person ask for this check? Only then is "up to date" worth saying
let appUpdateSaid = ''; // the last thing said aloud, so the same news is not read twice
let appUpdateQuarter = -1;

/** What the page says for each stage, and the one button that moves it on. */
function appUpdateView(s: AppUpdateState): { text: string; button?: { label: string; run: () => void } } {
  const ask = (run: () => Promise<AppUpdateState>) => () => {
    appUpdateAsked = true;
    void run().then(setAppUpdate);
  };
  switch (s.phase) {
    case 'checking':
      return { text: 'Checking for a newer version…' };
    case 'available':
      return {
        text: `Version ${s.latest} is available. You have version ${s.current}.`,
        button: { label: `Download version ${s.latest}`, run: ask(() => window.umm.downloadAppUpdate()) },
      };
    case 'downloading':
      return { text: `Downloading version ${s.latest}: ${s.percent ?? 0} percent.` };
    case 'ready':
      return {
        text: `Version ${s.latest ?? 'update'} is downloaded and ready. Installing closes the app and opens it again.`,
        button: { label: 'Restart and install', run: () => void window.umm.installAppUpdate() },
      };
    case 'error':
      return {
        text:
          s.during === 'download'
            ? 'The update could not be downloaded. Check your internet connection and try again.'
            : 'Could not check for a newer version. Check your internet connection and try again.',
        button: { label: 'Try again', run: ask(() => window.umm.checkAppUpdate()) },
      };
    default:
      return {
        text: `United Mod Manager ${s.current} is the newest version.`,
        button: { label: 'Check for updates', run: ask(() => window.umm.checkAppUpdate()) },
      };
  }
}

function setAppUpdate(s: AppUpdateState): void {
  appUpdate = s;
  // Say aloud only what changes the picture; progress only every quarter, so a screen reader is not flooded.
  let say = '';
  if (s.phase === 'available') say = `Version ${s.latest} of United Mod Manager is available. Open Home to download it.`;
  else if (s.phase === 'ready') say = 'The update is downloaded. Open Home to restart and install it.';
  else if (s.phase === 'error') say = appUpdateView(s).text;
  else if (s.phase === 'none' && appUpdateAsked) say = appUpdateView(s).text;
  else if (s.phase === 'checking' && appUpdateAsked) say = 'Checking for a newer version.';
  else if (s.phase === 'downloading') {
    const q = Math.floor((s.percent ?? 0) / 25);
    if (q !== appUpdateQuarter) say = `Downloading the update: ${q * 25} percent.`;
    appUpdateQuarter = q;
  }
  if (s.phase !== 'downloading') appUpdateQuarter = -1;
  if (s.phase !== 'checking' && s.phase !== 'downloading') appUpdateAsked = false;
  if (say && say !== appUpdateSaid) announce(say);
  appUpdateSaid = say || appUpdateSaid;
  if (s.phase === 'idle' || s.phase === 'none') appUpdateSaid = '';
  renderAppUpdate();
}

/** Fills the Home page's update section; keeps keyboard focus on the button if it was there. */
function renderAppUpdate(): void {
  const box = appUpdateBox;
  if (!box || !box.isConnected || !appUpdate || appUpdate.phase === 'unsupported') return;
  const view = appUpdateView(appUpdate);
  // Progress only changes the words, so the box (and keyboard focus inside it) stays as it is.
  const shown = box.querySelector<HTMLElement>('p[data-phase="downloading"]');
  if (appUpdate.phase === 'downloading' && shown) {
    shown.textContent = view.text;
    return;
  }
  const hadFocus = box.contains(document.activeElement);
  // The text can take focus, so pressing a button that goes away does not drop focus to the page top.
  const text = el('p', { tabindex: '-1', 'data-phase': appUpdate.phase }, view.text);
  box.replaceChildren(el('h2', {}, 'App updates'), text);
  let target: HTMLElement = text;
  if (view.button) {
    target = actionButton(view.button.label, 'appupdate', view.button.run);
    box.append(target);
  }
  if (hadFocus) target.focus();
}

// ---------- Home ----------

async function showHome(token: number, opts: ShowOptions): Promise<void> {
  const v = skeleton('Home');
  v.body.append(el('p', {}, 'The newest releases and updates for accessibility mods.'));
  appUpdateBox = el('section', { class: 'app-update' });
  v.body.append(appUpdateBox);
  void window.umm.getAppUpdate().then((s) => {
    appUpdate = s;
    renderAppUpdate();
  });
  v.status.textContent = 'Loading recent releases…';

  const feed = await window.umm.getFeed(opts.force === true).catch(() => null);
  if (token !== renderToken) return;

  v.body.append(el('h2', {}, 'Recent releases'));
  if (!feed || (feed.items.length === 0 && feed.failed > 0)) {
    v.status.textContent = 'Could not get release information. Check your internet connection and try again.';
  } else {
    v.status.textContent =
      feed.failed > 0
        ? `${plural(feed.items.length, 'release', 'releases')} shown. Release information for ${plural(feed.failed, 'mod', 'mods')} could not be loaded.`
        : `${plural(feed.items.length, 'release', 'releases')}, newest first.`;
    const list = el('ul', { class: 'cards' });
    for (const item of feed.items) {
      const gameNote = item.gameVersion ? `, for game version ${item.gameVersion}` : '';
      list.append(
        el(
          'li',
          {},
          el('h3', {}, item.name),
          el('p', { class: 'muted' }, item.game),
          el('p', {}, `Version ${item.version}${gameNote}`),
          el('p', {}, 'Released ', timeEl(item.date)),
          detailButton({ id: item.modId, name: item.name }, 'home'),
        ),
      );
    }
    v.body.append(list);
  }
  if (feed) v.body.append(el('p', { class: 'muted' }, catalogLine(feed.catalog)));
  v.body.append(actionButton('Refresh releases and mod list', 'refresh', () => void show('home', { force: true, focusKey: 'refresh' })));
  focusKey(opts.focusKey);
}

/** One plain sentence about which mod list is in use and whether GitHub could be reached. */
function catalogLine(c: CatalogInfo): string {
  const changed = dateFormat.format(new Date(c.revision));
  const base =
    c.source === 'github'
      ? `The mod list is up to date with GitHub (last changed ${changed}).`
      : c.source === 'cache'
        ? `The mod list was last downloaded from GitHub (last changed ${changed}).`
        : `The mod list is the copy that came with the app (last changed ${changed}).`;
  return c.error ? `${base} Could not check GitHub for a newer list: ${c.error}` : base;
}

/** Says something without changing the page, for results that belong to the whole app. */
function announce(text: string): void {
  const el = document.getElementById('announcer');
  if (!el) return;
  el.textContent = '';
  window.setTimeout(() => (el.textContent = text), 50); // a change is what gets read out
}

// ---------- Library ----------

function statusText(m: LibraryMod): string {
  if (m.status === 'update-available') return m.latestVersion ? `Update available: ${m.latestVersion}` : 'Update available';
  return m.status === 'up-to-date' ? 'Up to date' : 'Update status unknown';
}

async function showLibrary(token: number, opts: ShowOptions): Promise<void> {
  const v = skeleton('Library');
  v.status.textContent = 'Loading your library…';
  const lib = await window.umm.getLibrary().catch(() => null);
  if (token !== renderToken) return;
  if (!lib) {
    v.status.textContent = 'Could not load your library.';
    return;
  }
  updatesAvailable = lib.updatesAvailable;
  renderNav();

  const summary =
    lib.games.length === 0 ? 'No games found on this computer.' : `${plural(lib.games.length, 'game', 'games')} found on this computer.`;
  v.status.textContent = opts.message ? `${opts.message} ${summary}` : summary;

  const chooseFolder = async (game: { gameId: string; name: string }): Promise<void> => {
    const result = await window.umm.chooseGameFolder(game.gameId);
    if (result.canceled) return; // the user backed out; nothing changed and focus stays where it was
    if (!result.ok) {
      v.status.textContent = result.error ?? 'Could not use that folder.';
      return;
    }
    void show('library', { message: `Folder set for ${game.name}.`, focusKey: `choose-${game.gameId}` });
  };
  const chooseButton = (game: { gameId: string; name: string }, label: string): HTMLButtonElement =>
    actionButton(label, `choose-${game.gameId}`, () => void chooseFolder(game), `${label} for ${game.name}`);

  for (const game of lib.games) {
    const where = { steam: 'Found in Steam', 'known-folder': 'Found in its usual location', manual: 'A folder you chose' }[game.source];
    v.body.append(el('h2', {}, game.name), el('p', {}, `Folder: ${game.installPath}`), el('p', { class: 'muted' }, where));
    v.body.append(chooseButton(game, 'Choose a different folder'));
    if (game.source === 'manual') {
      v.body.append(
        actionButton(
          'Use automatic detection',
          `clear-${game.gameId}`,
          () => {
            void window.umm.clearGameFolder(game.gameId).then(() => show('library', { message: `Using automatic detection for ${game.name}.`, focusKey: `choose-${game.gameId}` }));
          },
          `Use automatic detection for ${game.name}`,
        ),
      );
    }

    v.body.append(el('h3', {}, 'Installed mods'));
    if (game.installed.length === 0) {
      v.body.append(el('p', {}, 'No mods installed for this game.'));
    } else {
      const list = el('ul', { class: 'cards' });
      for (const m of game.installed) {
        const card = el(
          'li',
          {},
          el('h4', {}, m.isDependency ? `${m.name} (needed by other mods)` : m.name),
          m.tracked
            ? el('p', {}, `Installed version ${m.installedVersion}`)
            : el('p', {}, `Found on your computer${m.foundVia ? ` (${m.foundVia})` : ''}. It was not installed by this app, so its updates are not tracked here.`),
          m.tracked ? el('p', {}, el('strong', {}, statusText(m))) : null,
          detailButton({ id: m.modId, name: m.name }, 'library'),
        );
        if (m.status === 'update-available') {
          const key = `update-${m.modId}`;
          card.append(
            actionButton('Update', key, () => void show('install', { modId: m.modId, from: 'library', methodId: m.methodId, gameVersion: m.gameVersion, openerKey: key }), `Update ${m.name}`),
          );
        }
        if (m.canRemove) {
          const key = `remove-${m.modId}`;
          card.append(actionButton('Remove', key, () => void show('install', { modId: m.modId, from: 'library', remove: true, openerKey: key }), `Remove ${m.name}`));
        }
        list.append(card);
      }
      v.body.append(list);
    }

    if (game.available.length > 0) {
      v.body.append(el('h3', {}, 'Available mods'));
      const list = el('ul', { class: 'cards' });
      for (const m of game.available) {
        list.append(el('li', {}, el('h4', {}, m.name), el('p', {}, m.description), detailButton(m, 'library')));
      }
      v.body.append(list);
    }
  }

  // Games that were not detected stay out of the list above; the user adds them here on purpose.
  v.body.append(el('h2', {}, 'Add a game'));
  if (lib.undetected.length === 0) {
    v.body.append(el('p', {}, 'Every game with mods in the catalog is already in your library.'));
  } else {
    const select = el('select', { id: 'add-game-select' });
    for (const g of lib.undetected) select.append(el('option', { value: g.gameId }, g.name));
    const add = actionButton('Choose folder…', 'add-game', () => {
      const game = lib.undetected.find((g) => g.gameId === select.value);
      if (game) void chooseFolder(game);
    });
    v.body.append(
      el('p', {}, 'Games that have mods but were not found on this computer. Pick one, then choose the folder it is installed in.'),
      el('label', { for: 'add-game-select' }, 'Game'),
      select,
      add,
    );
  }

  v.body.append(actionButton('Scan again', 'rescan', () => void show('library', { message: 'Scanned again.', focusKey: 'rescan' })));
  focusKey(opts.focusKey);
}

// ---------- Browse ----------

function modCard(m: ModSummary): HTMLLIElement {
  const rating = ratings[m.id];
  return el(
    'li',
    {},
    el('h3', {}, m.name),
    el('p', { class: 'muted' }, `${m.game} · by ${m.author}`),
    el('p', {}, m.description),
    el('p', { class: 'rating' }, rating ? starsEl(rating.average) : null, rating ? ' ' : null, ratingText(rating)),
    detailButton(m, 'browse'),
  );
}

async function showBrowse(token: number, opts: ShowOptions): Promise<void> {
  const v = skeleton('Browse');
  v.status.textContent = 'Loading…';
  // Ratings come from the website. Without them the list still works, just without stars.
  const found = await window.umm.getRatings().catch(() => null);
  if (token !== renderToken) return;
  ratings = found?.ratings ?? {};
  v.status.textContent = '';

  const search = el('input', { id: 'search', type: 'search', autocomplete: 'off' });
  const gameSelect = el('select', { id: 'game-filter' }, el('option', { value: '' }, 'All games'));
  const games = new Map(catalog.map((m) => [m.gameId, m.game]));
  for (const [id, name] of [...games].sort((a, b) => a[1].localeCompare(b[1]))) {
    gameSelect.append(el('option', { value: id }, name));
  }
  const sortSelect = el('select', { id: 'sort' }, el('option', { value: 'name' }, 'Name'), el('option', { value: 'rating' }, 'Highest rated'));
  const results = el('ul', { class: 'cards' });
  v.body.append(
    el(
      'search',
      {},
      el('div', { class: 'controls' },
        el('div', {}, el('label', { for: 'search' }, 'Search mods'), search),
        el('div', {}, el('label', { for: 'game-filter' }, 'Game'), gameSelect),
        el('div', {}, el('label', { for: 'sort' }, 'Sort by'), sortSelect),
      ),
    ),
    el('h2', {}, 'Mods'),
    results,
  );

  const byName = [...catalog].sort((a, b) => a.name.localeCompare(b.name));
  // Best average first; with equal averages, the one more people rated; unrated mods last, by name.
  const byRating = [...byName].sort((a, b) => (ratings[b.id]?.average ?? 0) - (ratings[a.id]?.average ?? 0) || (ratings[b.id]?.count ?? 0) - (ratings[a.id]?.count ?? 0));
  let announceTimer: number | undefined;

  function update(announceSoon: boolean): void {
    const q = search.value.trim().toLowerCase();
    const game = gameSelect.value;
    const matches = (sortSelect.value === 'rating' ? byRating : byName).filter(
      (m) => (!game || m.gameId === game) && (!q || [m.name, m.game, m.description, m.author].some((s) => s.toLowerCase().includes(q))),
    );
    results.replaceChildren(...matches.map(modCard));
    const text = matches.length === 0 ? 'No mods found.' : `${plural(matches.length, 'mod', 'mods')} found.`;
    window.clearTimeout(announceTimer);
    if (announceSoon) announceTimer = window.setTimeout(() => (v.status.textContent = text), 400); // wait for typing to pause
    else v.status.textContent = text;
  }

  search.addEventListener('input', () => update(true));
  gameSelect.addEventListener('change', () => update(false));
  sortSelect.addEventListener('change', () => update(false));
  update(false);
  if (found?.stale && !found.unavailable) v.status.textContent += ' Ratings may be out of date.';
  if (found?.unavailable) v.status.textContent += ' Ratings could not be loaded.';
  if (!focusKey(opts.focusKey)) v.h1.focus();
}

// ---------- Mod details ----------

async function showDetail(token: number, opts: ShowOptions): Promise<void> {
  const from = opts.from ?? 'browse';
  const back = actionButton(`Back to ${from[0].toUpperCase()}${from.slice(1)}`, 'back', () => void show(from, { focusKey: opts.openerKey }));
  const summary = catalog.find((m) => m.id === opts.modId);
  const v = skeleton(summary?.name ?? 'Mod details', back);
  v.status.textContent = 'Loading details…';

  const detail = opts.modId ? await window.umm.getMod(opts.modId).catch(() => null) : null;
  if (token !== renderToken) return;
  if (!detail) {
    v.status.textContent = 'This mod could not be found.';
    return;
  }
  const m = detail.manifest;
  document.title = `${m.name} – United Mod Manager`;
  v.h1.textContent = m.name;
  v.status.textContent = '';

  const facts: [string, Child][] = [
    ['Game', m.game.name],
    ['Authors', m.authors.join(', ')],
    ['Platforms', m.platforms.map((p) => ({ windows: 'Windows', macos: 'macOS', linux: 'Linux' }[p] ?? p)).join(', ')],
  ];
  if (m.gameVersions) facts.push(['Game versions', m.gameVersions.join(', ')]);
  if (m.license) facts.push(['License', m.license]);
  if (detail.release) {
    const r = detail.release;
    facts.push(['Latest release', el('span', {}, `${r.version}${r.gameVersion ? ` for game version ${r.gameVersion}` : ''}, `, timeEl(r.date))]);
  } else if (detail.releaseError) {
    facts.push(['Latest release', 'Could not be loaded right now.']);
  }
  const dl = el('dl', { class: 'facts' });
  for (const [k, val] of facts) dl.append(el('dt', {}, k), el('dd', {}, val));

  v.body.append(el('p', {}, m.summary));
  if (m.description) v.body.append(el('p', {}, m.description));
  v.body.append(el('h2', {}, 'Details'), dl);

  installSection(v, detail, from, opts.openerKey);

  if (m.dependencies?.length) {
    v.body.append(el('h2', {}, 'Also installs'));
    const list = el('ul');
    for (const d of m.dependencies) list.append(el('li', {}, detail.dependencyNames[d.id] ?? d.id));
    v.body.append(list);
  }
  if (m.conflicts?.length) {
    v.body.append(el('h2', {}, 'Things to know'));
    const list = el('ul');
    for (const c of m.conflicts) list.append(el('li', {}, c.note));
    v.body.append(list);
  }
  if (m.homepage) {
    const url = m.homepage;
    v.body.append(actionButton('Open homepage in your browser', 'homepage', () => void window.umm.openExternal(url)));
  }
  reviewsSection(v.body, m.id, token, from, opts.openerKey);
  focusKey(opts.focusKey);
}

// ---------- Ratings and reviews ----------

/** A question with two buttons, in place of the button that was pressed. Cancelling puts the keyboard back where it was. */
function confirmRow(question: string, yesLabel: string, noLabel: string, onYes: () => void, onNo: () => void): HTMLElement {
  const no = actionButton(noLabel, 'confirm-no', onNo);
  const yes = actionButton(yesLabel, 'confirm-yes', onYes);
  const row = el('div', { class: 'confirm', role: 'group', 'aria-label': question }, el('p', {}, question), yes, ' ', no);
  queueMicrotask(() => no.focus()); // the safe choice is the one the keyboard lands on
  return row;
}

function reviewItem(r: ReviewItem, modId: string, me: AccountInfo, onRemoved: (message: string) => void): HTMLLIElement {
  const when = el('span', {}, 'on ', timeEl(r.created));
  const yours = me.signedIn && me.username?.toLowerCase() === r.username.toLowerCase();
  const parts: Child[] = [
    el('p', { class: 'review-head' }, starsEl(r.rating), ' ', el('strong', {}, `${r.rating} out of 5`), ` by ${r.username}`, yours ? ' (you)' : '', ' ', when, r.edited ? el('span', { class: 'muted' }, ' (edited)') : null),
  ];
  // The text is set as text, never as HTML, because anyone with an account wrote it.
  if (r.text) parts.push(el('p', { class: 'review-text' }, r.text));
  const li = el('li', {}, ...parts);
  // Admins can remove other people's reviews. (People remove their own in the form above the list.)
  if (me.admin && !yours) {
    const slot = el('div', { class: 'review-actions' });
    const askButton = (): HTMLButtonElement =>
      actionButton('Delete this review', `delete-review-${r.id}`, () => {
        slot.replaceChildren(
          confirmRow(`Delete the review by ${r.username}? This cannot be undone.`, 'Yes, delete it', 'Keep it', async () => {
            const res = await window.umm.adminDeleteReview(modId, r.id).catch((): ReviewActionResult => ({ ok: false, error: 'That could not be done right now.' }));
            if (res.ok) onRemoved(`The review by ${r.username} was deleted.`);
            else slot.replaceChildren(el('p', { role: 'alert' }, res.error), askButton());
          }, () => {
            const b = askButton();
            slot.replaceChildren(b);
            b.focus();
          }),
        );
      }, `Delete the review by ${r.username}`);
    slot.append(askButton());
    li.append(slot);
  }
  return li;
}

/** Stars chosen with radio buttons, and text that is optional. `existing` is this person's review so far, if any. */
function reviewForm(modId: string, existing: ReviewItem | null, onSaved: (message: string) => void, onSignedOut: () => void): HTMLElement {
  const group = el('fieldset', {}, el('legend', {}, existing ? 'Change your rating' : 'Your rating'));
  const radios: HTMLInputElement[] = [];
  for (let i = 1; i <= 5; i++) {
    const c = choice('radio', 'my-rating', `my-rating-${i}`, String(i), plural(i, 'star', 'stars'), existing?.rating === i);
    radios.push(c.input);
    group.append(c.wrap);
  }
  const textField = field('my-review', 'Your review (optional)', { rows: 5, hint: 'Up to 2000 characters. What worked, and what did not?' });
  const area = textField.control as HTMLTextAreaElement;
  area.maxLength = 2000;
  area.value = existing?.text ?? '';
  const message = el('p', { role: 'status', class: 'status' });
  const actions = el('div', { class: 'review-actions' });

  const busy = (on: boolean): void => {
    for (const b of actions.querySelectorAll('button')) b.disabled = on;
  };
  const save = actionButton(existing ? 'Update my review' : 'Save my review', 'review-save', async () => {
    const picked = radios.find((r) => r.checked);
    if (!picked) {
      message.textContent = 'Choose a rating from 1 to 5 stars first.';
      radios[0].focus();
      return;
    }
    busy(true);
    message.textContent = 'Saving…';
    const res = await window.umm.setMyReview(modId, Number(picked.value), area.value).catch((): ReviewActionResult => ({ ok: false, error: 'That could not be saved right now.' }));
    if (res.ok) return onSaved(existing ? 'Your review was updated.' : 'Your review was saved.');
    busy(false);
    if (res.signedOut) return onSignedOut();
    message.textContent = res.error;
  });
  save.classList.add('primary');
  actions.append(save);

  if (existing) {
    const askDelete = (): HTMLButtonElement =>
      actionButton('Delete my review', 'review-delete', () => {
        actions.replaceChildren(
          confirmRow('Delete your review of this mod? This cannot be undone.', 'Yes, delete it', 'Keep it', async () => {
            const res = await window.umm.deleteMyReview(modId).catch((): ReviewActionResult => ({ ok: false, error: 'That could not be done right now.' }));
            if (res.ok) return onSaved('Your review was deleted.');
            if (res.signedOut) return onSignedOut();
            actions.replaceChildren(save, ' ', askDelete());
            message.textContent = res.error;
          }, () => {
            const b = askDelete();
            actions.replaceChildren(save, ' ', b);
            b.focus();
          }),
        );
      });
    actions.append(' ', askDelete());
  }
  return el('div', {}, group, textField.wrap, actions, message);
}

/** Adds the ratings and reviews of one mod to the page, and fills them in when they arrive. */
function reviewsSection(body: HTMLElement, modId: string, token: number, from: ViewName, openerKey?: string): void {
  const heading = el('h2', {}, 'Ratings and reviews');
  const status = el('p', { role: 'status', class: 'status' }, 'Loading reviews…');
  const summaryEl = el('div');
  const yours = el('div');
  const list = el('ul', { class: 'cards reviews' });
  const more = el('div');
  body.append(heading, status, summaryEl, yours, list, more);

  let account: AccountInfo = { signedIn: false, registerUrl: '', forgotUrl: '' };
  let shown = 0;

  /** The person's own review: a form when signed in, otherwise a way to sign in. */
  async function renderYours(focusAfter = false): Promise<void> {
    const h3 = el('h3', { tabindex: '-1' }, 'Your review');
    if (!account.signedIn) {
      yours.replaceChildren(
        h3,
        el('p', {}, account.expired ? 'Your sign-in has expired. Sign in again to rate this mod.' : 'Sign in to rate and review this mod. Reading reviews needs no account.'),
        actionButton('Go to the Account page', 'reviews-signin', () => void show('account', { modId, from, openerKey })),
      );
      return;
    }
    const mine = await window.umm.getMyReview(modId).catch((): ReviewActionResult => ({ ok: false, error: 'Your review could not be loaded right now.' }));
    if (token !== renderToken) return;
    if (!mine.ok && mine.signedOut) {
      account = await window.umm.getAccount().catch(() => account);
      return void renderYours(focusAfter);
    }
    if (!mine.ok) {
      yours.replaceChildren(h3, el('p', {}, mine.error), actionButton('Try again', 'review-retry', () => void renderYours(true)));
      return;
    }
    yours.replaceChildren(
      h3,
      el('p', { class: 'muted' }, `Signed in as ${account.username}.`),
      reviewForm(modId, mine.review, (m) => void reloadAll(m), () => void signedOutMidway()),
    );
    if (focusAfter) h3.focus();
  }

  async function signedOutMidway(): Promise<void> {
    account = await window.umm.getAccount().catch(() => ({ signedIn: false, expired: true, registerUrl: '', forgotUrl: '' }));
    await renderYours(true);
    status.textContent = 'Your sign-in has expired.';
  }

  /** Reloads the summary, the list and the person's own review, then says what happened. */
  async function reloadAll(announceText: string): Promise<void> {
    list.replaceChildren();
    more.replaceChildren();
    shown = 0;
    await Promise.all([load(true), renderYours()]);
    if (token !== renderToken) return;
    status.textContent = announceText;
    yours.querySelector<HTMLElement>('h3')?.focus();
  }

  /** Returns where in the list the reviews just added start. */
  async function load(first: boolean): Promise<number> {
    const res = await window.umm.getReviews(modId, shown).catch(() => ({ ok: false as const, error: 'Reviews could not be loaded right now.' }));
    if (token !== renderToken) return shown;
    more.replaceChildren();
    if (!res.ok) {
      status.textContent = res.error;
      const retry = actionButton('Try again', 'reviews-retry', () => { status.textContent = 'Loading reviews…'; void load(first); });
      more.append(retry);
      if (!first) retry.focus(); // the button that was pressed is gone, so keep the keyboard on something
      return shown;
    }
    const { summary, reviews, total } = res.page;
    if (first) {
      status.textContent = '';
      if (summary.count === 0) {
        summaryEl.replaceChildren(el('p', {}, 'Nobody has rated this mod yet.'));
      } else {
        const dist = el('ul', { class: 'distribution' });
        for (let i = 5; i >= 1; i--) dist.append(el('li', {}, `${plural(i, 'star', 'stars')}: ${summary.stars[String(i)] ?? 0}`));
        summaryEl.replaceChildren(el('p', {}, summary.average !== null ? starsEl(summary.average) : null, ' ', el('strong', {}, ratingText({ average: summary.average ?? 0, count: summary.count }))), dist);
      }
    }
    for (const r of reviews) list.append(reviewItem(r, modId, account, (m) => void reloadAll(m)));
    const before = shown;
    shown += reviews.length;
    if (!first && reviews.length > 0) status.textContent = `${plural(reviews.length, 'more review', 'more reviews')} shown.`;
    if (shown < total && reviews.length > 0) {
      more.append(actionButton(`Show more reviews (${total - shown} left)`, 'reviews-more', () => void load(false).then((at) => {
        // The button that was pressed is gone, so put the keyboard on the first review just added.
        const added = list.querySelectorAll<HTMLElement>(':scope > li')[at];
        added?.setAttribute('tabindex', '-1');
        added?.focus();
      })));
    }
    return before;
  }

  // Who is signed in decides what the list and the form look like, so ask first, then load both.
  void (async () => {
    account = await window.umm.getAccount().catch(() => account);
    if (token !== renderToken) return;
    await Promise.all([load(true), renderYours()]);
  })();
}

function installSection(v: { status: HTMLElement; body: HTMLElement }, detail: ModDetail, from: ViewName, openerKey?: string): void {
  const m = detail.manifest;
  const info = detail.install;
  v.body.append(el('h2', {}, 'Install'));

  if (!info.platformSupported) {
    v.body.append(el('p', {}, `${m.name} is not available for this operating system.`));
    return;
  }
  if (!info.gameFound) {
    v.body.append(
      el('p', {}, `${info.gameName} was not found on this computer. Add it in the Library first.`),
      actionButton('Go to Library', 'goto-library', () => void show('library', { focusKey: 'add-game' })),
    );
    return;
  }

  v.body.append(el('p', { class: 'muted' }, `Game folder: ${info.gamePath}`));
  if (info.installed) {
    const i = info.installed;
    if (i.tracked) {
      const status = i.status === 'update-available' ? `Update available${i.latestVersion ? `: ${i.latestVersion}` : ''}` : i.status === 'up-to-date' ? 'Up to date' : 'Update status unknown';
      v.body.append(el('p', {}, el('strong', {}, `Installed: version ${i.version}. ${status}.`)));
    } else {
      v.body.append(
        el('p', {}, el('strong', {}, `Already on your computer${i.foundVia ? ` (${i.foundVia})` : ''}.`), ' It was not installed by this app, so its version and updates are not tracked here.'),
      );
    }
  }

  const defaultMethod =
    info.methods.find((x) => x.id === info.installed?.methodId)?.id ?? info.methods.find((x) => x.recommended)?.id ?? info.methods[0]?.id;
  const fieldset = el('fieldset', {}, el('legend', {}, 'How to install'));
  for (const method of info.methods) {
    const id = `method-${method.id}`;
    fieldset.append(
      el(
        'div',
        { class: 'option' },
        el('input', { type: 'radio', name: 'method', id, value: method.id, checked: method.id === defaultMethod ? 'checked' : undefined }),
        el('label', { for: id }, method.label + (method.recommended ? ' (recommended)' : '')),
      ),
    );
  }
  v.body.append(fieldset);

  let versionSelect: HTMLSelectElement | undefined;
  if (m.gameVersions) {
    versionSelect = el('select', { id: 'game-version' }, el('option', { value: '' }, 'Choose a version'));
    for (const gv of m.gameVersions) versionSelect.append(el('option', { value: gv, selected: gv === info.installed?.gameVersion ? 'selected' : undefined }, gv));
    v.body.append(el('label', { for: 'game-version' }, `Which ${info.gameName} version do you have?`), versionSelect);
  }

  v.body.append(
    actionButton(info.installed?.tracked ? 'Review reinstall' : 'Review install', 'review', () => {
      const methodId = fieldset.querySelector<HTMLInputElement>('input[name="method"]:checked')?.value;
      if (!methodId) {
        v.status.textContent = 'Choose how to install.';
        return;
      }
      if (versionSelect && !versionSelect.value) {
        v.status.textContent = 'Choose your game version first.';
        versionSelect.focus();
        return;
      }
      void show('install', { modId: m.id, from, methodId, gameVersion: versionSelect?.value || undefined, openerKey });
    }),
  );
  if (info.installed?.canRemove) {
    v.body.append(actionButton('Remove', 'remove', () => void show('install', { modId: m.id, from, remove: true, openerKey })));
  }
}

// ---------- Install / remove ----------

async function showInstall(token: number, opts: ShowOptions): Promise<void> {
  const modId = opts.modId ?? '';
  const from = opts.from ?? 'browse';
  let known = catalog.find((m) => m.id === modId)?.name ?? 'this mod'; // replaced by the real name once the plan loads
  const backToDetail = (): void => void show('detail', { modId, from, openerKey: opts.openerKey, focusKey: 'review' });
  const backButton = actionButton(`Back to ${known}`, 'back', backToDetail);
  const v = skeleton(opts.remove ? `Remove ${known}` : `Install ${known}`, backButton);
  v.status.textContent = 'Preparing…';

  const res = opts.remove ? await window.umm.planRemove(modId) : await window.umm.planInstall(modId, opts.methodId ?? '', opts.gameVersion);
  if (token !== renderToken) return;
  if (!res.ok) {
    v.status.textContent = res.error;
    return;
  }
  const plan = res.plan;
  known = plan.modName;
  backButton.textContent = `Back to ${known}`;
  v.h1.textContent = plan.title;
  document.title = `${plan.title} – United Mod Manager`;
  v.status.textContent = '';

  v.body.append(el('h2', {}, 'What will happen'));
  const steps = el('ol');
  for (const s of plan.steps) steps.append(el('li', {}, s));
  v.body.append(steps);

  if (plan.skipped.length > 0) {
    v.body.append(el('h2', {}, 'Already on your computer'));
    const list = el('ul');
    for (const s of plan.skipped) list.append(el('li', {}, s));
    v.body.append(list);
  }

  if (plan.warnings.length > 0) {
    v.body.append(el('h2', {}, 'Please note'));
    const list = el('ul');
    for (const w of plan.warnings) list.append(el('li', {}, w));
    v.body.append(list);
  }

  const boxes: { id: string; input: HTMLInputElement }[] = [];
  if (plan.confirmations.length > 0) {
    const set = el('fieldset', {}, el('legend', {}, 'Please confirm'));
    for (const c of plan.confirmations) {
      const id = `confirm-${c.id}`;
      const input = el('input', { type: 'checkbox', id });
      boxes.push({ id: c.id, input });
      set.append(el('div', { class: 'option' }, input, el('label', { for: id }, c.text)));
    }
    v.body.append(set);
  }

  const run = async (): Promise<void> => {
    const unticked = boxes.find((b) => !b.input.checked);
    if (unticked) {
      v.status.textContent = 'Tick the box to confirm, or choose Cancel.';
      unticked.input.focus();
      return;
    }
    const progress = el('p');
    const working = el('h2', { tabindex: '-1' }, opts.remove ? 'Removing' : 'Installing');
    v.body.replaceChildren(working, progress);
    working.focus(); // the button that was pressed is gone, so keep the keyboard on the page
    v.status.textContent = 'Starting…';

    let lastStep = 0;
    let lastBucket = -2;
    const stopListening = window.umm.onInstallProgress((p) => {
      if (p.planId !== plan.planId || token !== renderToken) return;
      // Announce each new step, and download progress only every quarter, so the screen reader is not flooded.
      const bucket = p.percent === undefined ? -1 : Math.floor(p.percent / 25);
      if (p.step === lastStep && bucket === lastBucket) return;
      lastStep = p.step;
      lastBucket = bucket;
      const text = `Step ${p.step} of ${p.of}: ${p.text}${p.percent !== undefined ? ` (${p.percent}%)` : ''}`;
      v.status.textContent = text;
      progress.textContent = text;
    });
    const result = await window.umm.runPlan(plan.planId, boxes.map((b) => b.id));
    stopListening();
    if (token !== renderToken) return; // the user moved on; the work itself still finished

    const heading = el('h2', { tabindex: '-1' }, result.ok ? 'Finished' : 'Something went wrong');
    v.status.textContent = '';
    v.body.replaceChildren(heading, el('p', {}, result.message));
    if (result.notes.length > 0) {
      v.body.append(el('h3', {}, 'Notes'));
      const list = el('ul');
      for (const n of result.notes) list.append(el('li', {}, n));
      v.body.append(list);
    }
    v.body.append(
      actionButton(`Back to ${known}`, 'back-to-mod', backToDetail),
      actionButton('Go to Library', 'goto-library', () => void show('library')),
    );
    heading.focus();
    void refreshUpdateCount();
  };

  v.body.append(actionButton(opts.remove ? 'Remove' : 'Install', 'go', () => void run()), actionButton('Cancel', 'cancel', backToDetail));
}

// ---------- Submit a mod ----------

const GUIDE_URL = 'https://github.com/blindgoofball/UnitedModManager#adding-a-mod';

function field(id: string, label: string, opts: { hint?: string; required?: boolean; rows?: number; type?: string } = {}) {
  const hintId = opts.hint ? `${id}-hint` : undefined;
  const control: HTMLInputElement | HTMLTextAreaElement = opts.rows
    ? el('textarea', { id, rows: String(opts.rows), 'aria-describedby': hintId })
    : el('input', { id, type: opts.type ?? 'text', autocomplete: 'off', 'aria-describedby': hintId });
  const wrap = el(
    'div',
    { class: 'field' },
    el('label', { for: id }, label + (opts.required ? ' (required)' : '')),
    opts.hint ? el('p', { id: hintId, class: 'hint' }, opts.hint) : null,
    control,
  );
  return { wrap, control };
}

function choice(type: 'radio' | 'checkbox', name: string, id: string, value: string, label: string, checked = false) {
  const input = el('input', { type, name, id, value, checked: checked ? 'checked' : undefined });
  return { wrap: el('div', { class: 'option' }, input, el('label', { for: id }, label)), input };
}

async function showSubmit(token: number, opts: ShowOptions): Promise<void> {
  const v = skeleton('Submit a mod');
  v.body.append(
    el('p', {}, 'Know an accessibility mod that is not in the list, or made one? Describe it here. The app writes the catalog entry for you, checks it with the same rules the repository uses, and helps you send it.'),
    el('p', {}, 'Nothing is sent anywhere until you choose to. You will need a free GitHub account to finish.'),
  );

  // --- About the mod
  const name = field('s-name', 'Name of the mod', { required: true });
  const summary = field('s-summary', 'Short description', { required: true, hint: 'One or two sentences, up to 300 characters.' });
  const description = field('s-description', 'Longer description', { rows: 4, hint: 'Optional.' });
  const authors = field('s-authors', 'Who made it', { required: true, hint: 'Separate several names with commas.' });
  const homepage = field('s-homepage', 'Homepage', { type: 'url', hint: 'Optional. A web address starting with https://.' });
  const license = field('s-license', 'License', { hint: 'Optional, for example GPL-3.0 or MIT.' });
  v.body.append(el('h2', {}, 'About the mod'), name.wrap, summary.wrap, description.wrap, authors.wrap, homepage.wrap, license.wrap);

  // --- The game
  const games = new Map(catalog.map((m) => [m.gameId, m.game]));
  const gameSelect = el('select', { id: 's-game' });
  for (const [id, label] of [...games].sort((a, b) => a[1].localeCompare(b[1]))) gameSelect.append(el('option', { value: id }, label));
  gameSelect.append(el('option', { value: '' }, 'A game that is not listed yet'));
  const newGame = field('s-newgame', 'Name of the game', { required: true, hint: 'Its full, official name. The mod will still work; people just choose the game folder themselves until someone adds detection for it.' });
  const newGameGroup = el('div', { class: 'group' }, newGame.wrap);
  const platformSet = el('fieldset', {}, el('legend', {}, 'Works on'));
  const platformBoxes = [
    choice('checkbox', 'platform', 's-p-windows', 'windows', 'Windows', true),
    choice('checkbox', 'platform', 's-p-macos', 'macos', 'macOS'),
    choice('checkbox', 'platform', 's-p-linux', 'linux', 'Linux'),
  ];
  for (const p of platformBoxes) platformSet.append(p.wrap);
  v.body.append(el('h2', {}, 'The game'), el('div', { class: 'field' }, el('label', { for: 's-game' }, 'Game'), gameSelect), newGameGroup, platformSet);

  // --- How it is installed
  const kinds = [
    choice('radio', 'install', 's-i-installer', 'installer', 'An installer program that people run', false),
    choice('radio', 'install', 's-i-zip', 'zip', 'A zip file that is unpacked into the game folder', true),
    choice('radio', 'install', 's-i-workshop', 'workshop', 'Steam Workshop only', false),
  ];
  const kindSet = el('fieldset', {}, el('legend', {}, 'How do people install it?'));
  for (const k of kinds) kindSet.append(k.wrap);
  v.body.append(el('h2', {}, 'How people install it'), kindSet);

  const repo = field('s-repo', 'GitHub repository', { required: true, hint: 'As owner/name, for example Blindgoofball/United-Minecraft. The mod is downloaded from the latest release there.' });
  const tag = field('s-tag', 'Release tag to always use', { hint: 'Leave empty unless every update replaces one fixed release, such as a release called dev.' });
  const githubGroup = el('div', { class: 'group' }, repo.wrap, tag.wrap);

  const installerAsset = field('s-iasset', 'Installer file name in the release', { required: true, hint: 'You can use * for a changing part, such as my-installer-*.exe.' });
  const hashDigest = choice('radio', 'hash', 's-h-digest', 'digest', 'The hash GitHub records for the file (nothing to publish)', true);
  const hashFile = choice('radio', 'hash', 's-h-file', 'file', 'A hash file published in the same release', false);
  const hashFileName = field('s-hashfile', 'Hash file name', { required: true, hint: 'For example my-installer.exe.sha256.' });
  const hashFileGroup = el('div', { class: 'group' }, hashFileName.wrap);
  const hashSet = el('fieldset', {}, el('legend', {}, 'How can people check the download is genuine?'), hashDigest.wrap, hashFile.wrap, hashFileGroup);
  const interactive = choice('checkbox', 'interactive', 's-interactive', 'yes', 'The installer opens its own window, and the person finishes it there', true);
  const selfUpdating = choice('checkbox', 'selfupdating', 's-selfupdating', 'yes', 'Running the installer again also updates the mod');
  const leftover = field('s-leftover', 'A file the installer leaves in the game folder', {
    hint: 'Optional, but it lets the app recognise and remove the mod. A path inside the game folder, such as mods/my-mod-*.jar. A * needs at least four fixed characters before it.',
  });
  const installerGroup = el('div', { class: 'group' }, installerAsset.wrap, hashSet, interactive.wrap, selfUpdating.wrap, leftover.wrap);

  const zipAsset = field('s-zasset', 'Zip file name in the release', { required: true, hint: 'For example MyMod.zip.' });
  const unpackInto = field('s-unpack', 'Unpack into this folder inside the game folder', { hint: 'For example Mods. Leave empty to unpack into the game folder itself.' });
  const createdFolder = field('s-created', 'Name of the folder the zip creates', { hint: 'Optional, but it lets the app recognise and remove the mod. For example MyMod.' });
  const script = field('s-script', 'Script to run after unpacking', {
    hint: 'Optional. For mods that come with their own install script. Its path inside the folder you unpack into, for example MyMod/install.bat. Only .exe, .bat, .cmd and .ps1 files can be run.',
  });
  const scriptInteractive = choice('checkbox', 'scriptinteractive', 's-script-interactive', 'yes', 'The script opens a window and asks the person questions', true);
  const scriptInTemp = choice('checkbox', 'scriptintemp', 's-script-temp', 'yes', 'Unpack into a temporary folder that is deleted afterwards, so nothing is left in the game folder (the script is the installer)');
  const mergeFiles = choice('checkbox', 'mergefiles', 's-merge', 'yes', 'The zip has a folder that other mods or the player\'s settings also use, such as BepInEx, MelonLoader or UserData. Add to it instead of moving the existing folder to a backup');
  const zipGroup = el('div', { class: 'group' }, zipAsset.wrap, unpackInto.wrap, createdFolder.wrap, mergeFiles.wrap, script.wrap, scriptInteractive.wrap, scriptInTemp.wrap);

  const workshopId = field('s-workshop', 'Steam Workshop item number', { required: true, hint: 'The number at the end of the item\'s Steam address, after id=.' });
  const workshopGroup = el('div', { class: 'group' }, workshopId.wrap);
  v.body.append(githubGroup, installerGroup, zipGroup, workshopGroup);

  const result = el('div');
  const readForm = (): SubmitForm => ({
    name: name.control.value, id: '', summary: summary.control.value, description: description.control.value, authors: authors.control.value,
    homepage: homepage.control.value, license: license.control.value, gameChoice: gameSelect.value, newGameName: newGame.control.value,
    platforms: platformBoxes.filter((p) => p.input.checked).map((p) => p.input.value as Platform),
    install: (kinds.find((k) => k.input.checked)?.input.value ?? 'zip') as SubmitForm['install'],
    repo: repo.control.value, tag: tag.control.value, workshopItemId: workshopId.control.value, installerAsset: installerAsset.control.value,
    hashSource: hashFile.input.checked ? 'file' : 'digest', hashFile: hashFileName.control.value, interactive: interactive.input.checked,
    selfUpdating: selfUpdating.input.checked, leftoverPath: leftover.control.value, zipAsset: zipAsset.control.value,
    unpackInto: unpackInto.control.value, createdFolder: createdFolder.control.value,
    scriptPath: script.control.value, scriptInteractive: scriptInteractive.input.checked, scriptInTemp: scriptInTemp.input.checked,
    mergeFiles: mergeFiles.input.checked,
  });

  const updateVisibility = (): void => {
    const kind = kinds.find((k) => k.input.checked)?.input.value;
    githubGroup.hidden = kind === 'workshop';
    installerGroup.hidden = kind !== 'installer';
    zipGroup.hidden = kind !== 'zip';
    workshopGroup.hidden = kind !== 'workshop';
    newGameGroup.hidden = gameSelect.value !== '';
    hashFileGroup.hidden = !hashFile.input.checked;
    // A scratch folder is not in the game folder and leaves nothing behind, so these two do not apply.
    unpackInto.wrap.hidden = scriptInTemp.input.checked;
    createdFolder.wrap.hidden = scriptInTemp.input.checked;
    mergeFiles.wrap.hidden = scriptInTemp.input.checked;
  };
  for (const k of kinds) k.input.addEventListener('change', updateVisibility);
  hashDigest.input.addEventListener('change', updateVisibility);
  hashFile.input.addEventListener('change', updateVisibility);
  scriptInTemp.input.addEventListener('change', updateVisibility);
  gameSelect.addEventListener('change', updateVisibility);
  updateVisibility();

  // --- The result
  function renderResult(res: SubmitCheckResult & { json?: string }, focus: 'heading' | string): void {
    const heading = el('h2', { tabindex: '-1' }, 'Your mod entry');
    const n = res.problems.length;
    v.status.textContent = n === 0 ? 'No problems found.' : `${plural(n, 'problem', 'problems')} to fix.`;
    result.replaceChildren(heading);

    if (n > 0) {
      const list = el('ul');
      for (const p of res.problems) list.append(el('li', {}, p));
      result.append(el('h3', {}, 'Problems to fix'), list);
    }
    if (res.notes.length > 0) {
      const list = el('ul');
      for (const note of res.notes) list.append(el('li', {}, note));
      result.append(el('h3', {}, 'What was checked'), list);
    }

    if (res.json) {
      const area = el('textarea', { id: 's-json', rows: '20', spellcheck: 'false', class: 'code' });
      area.value = res.json;
      result.append(
        el('h3', {}, 'The mod file'),
        el('label', { for: 's-json' }, 'This is the file that will be added to the catalog. You can edit it, then check it again.'),
        area,
      );
      const say = (text: string): void => {
        v.status.textContent = text;
      };
      result.append(
        actionButton('Check again', 'check-again', () => {
          void window.umm.checkSubmission(area.value).then((r) => renderResult({ ...r, json: area.value }, 'check-again'));
        }),
        actionButton('Copy to the clipboard', 'copy', () => {
          void window.umm.copySubmission(area.value).then((ok) => say(ok ? 'Copied to the clipboard.' : 'There is nothing to copy.'));
        }),
        actionButton('Save as a file…', 'save', () => {
          void window.umm.saveSubmission(area.value).then((r) => {
            if (r.canceled) return;
            say(r.ok ? `Saved to ${r.path}.` : (r.error ?? 'Could not save the file.'));
          });
        }),
        actionButton('Open GitHub to submit', 'github', () => {
          void window.umm.openSubmissionOnGithub(area.value).then((r) => {
            if (!r.ok) return say(r.error ?? 'Could not open GitHub.');
            say(
              r.prefilled
                ? 'GitHub is opening in your browser with your file filled in.'
                : 'GitHub is opening in your browser. The file was too long to fill in automatically, so it is on your clipboard. Paste it into the large text box.',
            );
          });
        }),
      );
      result.append(
        el('h3', {}, 'What happens next'),
        el(
          'ol',
          {},
          el('li', {}, '"Open GitHub to submit" opens a page in your browser with your file ready to add. GitHub asks you to sign in; a free account is enough.'),
          el('li', {}, 'You cannot change this project directly, so GitHub offers to make your own copy and walks you through opening a pull request. Follow its prompts.'),
          el('li', {}, 'Automatic checks run on your pull request. If one fails, GitHub shows the problem on your file, and you can fix it there.'),
          el('li', {}, 'Someone reviews it. Once it is accepted, the mod appears in the app for everyone, with no app update needed.'),
        ),
        el('p', {}, 'Prefer to do it by hand? Use "Save as a file" and add the file to the catalog/mods folder in your own copy of the repository.'),
        actionButton('Read the contributor guide', 'guide', () => void window.umm.openExternal(GUIDE_URL)),
      );
    }
    if (focus === 'heading') heading.focus();
    else focusKey(focus);
  }

  v.body.append(
    actionButton('Create my entry', 'create', () => {
      v.status.textContent = 'Checking…';
      void window.umm.buildSubmission(readForm()).then((res) => {
        if (token === renderToken) renderResult(res, 'heading');
      });
    }),
    result,
  );
  focusKey(opts.focusKey);
}

// ---------- Account ----------

async function showAccount(token: number, opts: ShowOptions): Promise<void> {
  // Opened from a mod's page, this has a way back to it.
  const back = opts.modId
    ? actionButton('Back to the mod', 'back', () => void show('detail', { modId: opts.modId, from: opts.from, openerKey: opts.openerKey }))
    : undefined;
  const v = skeleton('Account', back);
  v.status.textContent = 'Checking your sign-in…';
  const acct = await window.umm.getAccount().catch(() => null);
  if (token !== renderToken) return;
  v.status.textContent = opts.message ?? '';
  if (!acct) {
    v.status.textContent = 'Could not check your account. Try again in a little while.';
    return;
  }

  if (acct.signedIn) {
    v.body.append(el('p', {}, `You are signed in as ${acct.username}.`));
    if (acct.admin) v.body.append(el('p', {}, 'This account can delete other people’s reviews.'));
    if (acct.unverified) v.body.append(el('p', { class: 'muted' }, 'The website could not be reached just now, so this has not been confirmed.'));
    if (acct.remembered === false) v.body.append(el('p', { class: 'muted' }, 'This computer cannot keep your sign-in safely, so you will need to sign in again the next time you open the app.'));
    v.body.append(
      el('p', { class: 'muted' }, 'Your password is never kept by this app. Changing your password on the website signs this app out.'),
      actionButton('Sign out', 'sign-out', () => {
        void window.umm.signOut().then(() => show('account', { message: 'You are signed out.', from: opts.from, modId: opts.modId, openerKey: opts.openerKey }));
      }),
    );
    return void focusKey(opts.focusKey);
  }

  v.body.append(el('p', {}, 'Sign in with your Nibble Nerds account to rate and review mods. Reading ratings and reviews needs no account.'));
  if (acct.expired) v.body.append(el('p', { class: 'notice', role: 'alert' }, 'Your saved sign-in is no longer valid, for example because the password was changed. Please sign in again.'));

  const userField = field('acct-user', 'User name', { required: true });
  const passField = field('acct-pass', 'Password', { required: true, type: 'password' });
  userField.control.setAttribute('autocomplete', 'username');
  passField.control.setAttribute('autocomplete', 'current-password');
  const message = el('p', { role: 'status', class: 'status' });
  const submit = el('button', { type: 'submit', class: 'action primary', 'data-key': 'sign-in' }, 'Sign in');
  const form = el('form', { 'aria-label': 'Sign in' }, userField.wrap, passField.wrap, submit, message);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const username = (userField.control as HTMLInputElement).value;
    const password = (passField.control as HTMLInputElement).value;
    submit.disabled = true;
    message.textContent = 'Signing in…';
    void window.umm.signIn(username, password).then((res) => {
      (passField.control as HTMLInputElement).value = ''; // never leave it sitting in the page
      if (token !== renderToken) return;
      if (res.ok) return void show('account', { message: `Signed in as ${res.account.username}.`, from: opts.from, modId: opts.modId, openerKey: opts.openerKey });
      submit.disabled = false;
      message.textContent = res.error;
      (passField.control as HTMLInputElement).focus();
    });
  });
  v.body.append(
    form,
    el('h2', {}, 'No account yet, or forgot your password?'),
    el('p', {}, 'Accounts are made and managed on the Nibble Nerds website.'),
    actionButton('Create an account on the website', 'register', () => void window.umm.openExternal(acct.registerUrl)),
    ' ',
    actionButton('Reset your password on the website', 'forgot', () => void window.umm.openExternal(acct.forgotUrl)),
  );
  if (!focusKey(opts.focusKey)) userField.control.focus();
}

// ---------- navigation ----------

async function show(view: ViewName, opts: ShowOptions = {}): Promise<void> {
  const token = ++renderToken;
  current = { view, from: opts.from };
  renderNav();
  if (view === 'home') await showHome(token, opts);
  else if (view === 'library') await showLibrary(token, opts);
  else if (view === 'browse') await showBrowse(token, opts);
  else if (view === 'install') await showInstall(token, opts);
  else if (view === 'submit') await showSubmit(token, opts);
  else if (view === 'account') await showAccount(token, opts);
  else await showDetail(token, opts);
}

/** Refreshes the update count shown next to Library in the navigation. */
async function refreshUpdateCount(): Promise<void> {
  const lib = await window.umm.getLibrary().catch(() => null);
  if (!lib) return;
  updatesAvailable = lib.updatesAvailable;
  renderNav();
}

async function init(): Promise<void> {
  // Listen before anything else loads, so a newer mod list that arrives early is not missed.
  window.umm.onAppUpdate(setAppUpdate);
  window.umm.onCatalogChanged(() => {
    void window.umm.listMods().then((mods) => {
      catalog = mods;
      announce('The mod list was updated. Open Browse to see it.');
    });
  });
  for (const b of navButtons) b.addEventListener('click', () => void show(b.dataset.view as ViewName));
  catalog = await window.umm.listMods();
  // Load the library once up front so the update count shows in the navigation.
  void refreshUpdateCount();
  await show('home');
}

void init();
