# Mod manifest schema: design draft (v1)

Status: IMPLEMENTED as schema v1. The authoritative definition is
`catalog/schema/mod.schema.json`, validated by `scripts/build-catalog.js`
(`npm run catalog`). The two example manifests below are older drafts; the real
ones are in `catalog/mods/`. Decisions made with the project owner:

- Game version is picked by the user (declared as `gameVersions`), never detected.
  This keeps the app free of per-game code.
- Workshop-only mods are listed: `source` can be `{ "type": "workshop", "itemId": "..." }`.
- RimWorld Access's settings file replaces the user's `ModsConfig.xml` (confirmed
  from experience), so every `copy` step must back up or skip, and the manifest
  warns the user first. The validator enforces the backup rule.
- Game files are optional and not needed for submissions.

## Edge cases the schema must handle

From United Minecraft (checked against its v2.3.0 release):

1. Interactive installer that updates the mod and the game by itself.
2. Release tag mixes mod version and game version (`v2.3.0+mc26.3`).
3. Several assets per release (installer, Fabric jar, NeoForge jar, hash file).
4. Hash published as a separate `.sha256` asset.

From RimWorld Access (installation page, as relayed by a subagent; the
ModsConfig overwrite behavior below is NOT confirmed by the page):

5. Two install routes: Steam Workshop (recommended) and manual zip.
6. Workshop install cannot be done silently; the user must click Subscribe in Steam.
7. A required dependency (Harmony) with its own Workshop id and its own GitHub releases.
8. Files go to `<game>/Mods`, and that path differs per platform and game version
   (macOS 1.6 uses a path inside the .app bundle).
9. A follow-up file step outside the game folder: a version-specific
   `ModsConfig.xml` goes into the user's config folder (`LocalLow\...` on Windows).
   Replacing that file may wipe the user's other mod activations, so it needs a
   backup and a confirmation, or a smarter merge.
10. Two supported game versions (1.6, 1.7 beta) needing different files.
11. Download URL points at a rolling `dev` tag, not a versioned release, so
    "newer version" cannot be detected from the tag. Compare the asset instead.
12. Switching routes leaves a stale copy that can load instead of, or twice with,
    the new one. Needs a conflict warning.
13. Linux is not documented at all, so platform support must be explicit.

## Decisions

### One file per mod; games are inline, with an optional games file
A mod file carries `game: { id, name }`. A contributor adds one file, never two.
CI checks that every mod using the same game `id` gives the same `name`, which
catches typos like `minecraft` vs `minecraft-java`.

Per-game data that mods should not repeat (Steam app id, executable name, how to
read the game version, default folders) lives in an OPTIONAL
`catalog/games/<id>.json`, added by a maintainer or by a contributor who wants
auto-detection. Without it the app falls back to asking the user for the game
folder. So a new game never blocks a mod submission.

### Install is an ordered list of steps, not a fixed "install type"
Instead of `extract` / `installer` / `extract-and-run` enums, a method is a list
of steps from a small vocabulary. New combinations need no app changes.

| Step | Purpose |
|---|---|
| `download` | Fetch a release asset (glob match) or a URL; verify hash. |
| `extract` | Unpack an archive to a folder; optional `stripTopLevel`. |
| `run` | Launch an executable; `interactive` or with `args`; may need `elevate`. |
| `copy` | Place a downloaded file at a path; `backup` and `ifExists` rules. |
| `open` | Hand a URL to the OS (Steam Workshop page, `steam://...`). |
| `note` | Text shown to the user for things we cannot automate. |
| `workshop` | Download a Steam Workshop item without Steam (for copies from GOG or the Xbox app) and add its files to a folder. |
| `shortcut` | Make a Windows shortcut, usually in the Start menu, for games that need a special way to start with mods. |

A mod lists one or more `methods` (RimWorld Access has two). Each method can
restrict itself by `platforms` and `when` conditions, and can be `recommended`.

### Paths use tokens, never raw paths
`{game}` (detected or chosen game folder), `{home}`, `{appdata}`,
`{localappdata}`, `{locallow}`, `{documents}`, and on Windows `{startmenu}` (the
user's Start menu programs folder). Anything outside `{game}` must be
declared so the UI can tell the user which files will be touched.

### Updates are a strategy, not an assumption
`updates.strategy` is one of:
- `release-tag`: compare the latest release tag (with optional `versionFrom` regex
  to pull the mod version out of tags like `v2.3.0+mc26.3`).
- `asset-changed`: compare the asset's hash or timestamp. Used by United Minecraft
  (re-download only when the installer changes) and RimWorld Access (`dev` tag).
- `external`: Workshop or self-updating; the manager only reports, never updates.
Plus `selfUpdating: true` when the installer maintains the mod itself.

### Dependencies are catalog entries
Harmony is its own small manifest (`kind: "dependency"`, hidden from browsing).
Mods reference it by id, so it is installed or flagged once and shared.

### Integrity
A `download` step can verify with an inline `sha256`, a sidecar asset
(`sha256Asset`), or GitHub's own asset digest. One of these is required for any
step that leads to running or executing a file.

### Patterns are globs, not regexes
Contributors should write `united-installer.exe` or `*-fabric.jar`, not escaped
regexes. (The earlier draft used regexes; that was a mistake.)

## Draft: United Minecraft

```json
{
  "schemaVersion": 1,
  "id": "united-minecraft",
  "name": "United Minecraft",
  "summary": "Full accessibility for blind players in Minecraft (Fabric and NeoForge).",
  "authors": ["Blindgoofball"],
  "homepage": "https://github.com/Blindgoofball/United-Minecraft",
  "license": "GPL-3.0",
  "game": { "id": "minecraft-java", "name": "Minecraft: Java Edition" },
  "platforms": ["windows"],
  "source": { "type": "github", "repo": "Blindgoofball/United-Minecraft" },
  "methods": [
    {
      "id": "installer",
      "label": "Installer (handles game and mod updates itself)",
      "recommended": true,
      "steps": [
        { "type": "download", "asset": "united-installer.exe", "sha256Asset": "united-installer.exe.sha256" },
        { "type": "run", "file": "united-installer.exe", "interactive": true }
      ]
    }
  ],
  "updates": {
    "strategy": "asset-changed",
    "asset": "united-installer.exe",
    "selfUpdating": true,
    "versionFrom": { "tag": "^v(?<mod>[\\d.]+)\\+mc(?<game>[\\d.]+)$" }
  }
}
```

## Draft: RimWorld Access

```json
{
  "schemaVersion": 1,
  "id": "rimworld-access",
  "name": "RimWorld Access",
  "summary": "Screen reader accessibility for RimWorld.",
  "game": { "id": "rimworld", "name": "RimWorld" },
  "platforms": ["windows", "macos"],
  "source": { "type": "github", "repo": "aaronr7734/rimworld_access", "tag": "dev" },
  "dependencies": [{ "id": "harmony-rimworld" }],
  "methods": [
    {
      "id": "workshop",
      "label": "Steam Workshop (recommended)",
      "recommended": true,
      "steps": [
        { "type": "open", "url": "steam://url/CommunityFilePage/3750094441" },
        { "type": "note", "text": "Click Subscribe, then choose Subscribe to All so Harmony is included." }
      ]
    },
    {
      "id": "manual",
      "label": "Manual install (no Steam, or you manage files yourself)",
      "steps": [
        { "type": "download", "asset": "RimWorldAccess-dev.zip" },
        { "type": "extract", "to": "{game}/Mods", "stripTopLevel": false }
      ]
    }
  ],
  "afterInstall": [
    {
      "when": { "game": "rimworld", "version": "1.6" },
      "type": "copy",
      "from": { "url": "https://rimworldaccess.com/files/ModsConfig.xml" },
      "to": "{locallow}/Ludeon Studios/RimWorld by Ludeon Studios/Config/ModsConfig.xml",
      "backup": true,
      "ifExists": "ask"
    }
  ],
  "conflicts": [
    { "note": "A leftover manual copy in Mods loads instead of the Workshop copy. Remove it first." }
  ],
  "updates": { "strategy": "asset-changed", "asset": "RimWorldAccess-dev.zip" }
}
```

(The macOS path, the 1.7 variant of the config step and the Harmony manifest are
left out of the example for brevity. The Workshop `steam://` URL is untested.)

## Detecting and removing mods (added after the first install tests)

The manager used to know only what it had installed itself. Real computers are messier: on the
project owner's machine Harmony came from the Steam Workshop, RimWorld Access was a manual copy,
and United Minecraft's installer put a jar in `.minecraft/mods`.

- **`detect`**: a list of `{ method, path }` rules. The first path that exists means "this mod is
  here", and `method` says how it was installed. Used to skip dependencies that are already
  present, and to list mods in the Library that the manager did not install (shown as "found on
  your computer", with no version or update tracking).
- **`{workshop}` token**: the game's Steam Workshop folder, found next to its install folder
  (`steamapps/workshop/content/<appid>`). Only available for games that live in Steam.
- **`uninstall`**: steps using `delete` (moves to a backup folder, never erases), `open` and `note`.
  A step's `when.method` limits it to mods installed that way, so RimWorld Access can delete its
  folder when installed by hand and send you to Steam when it came from the Workshop.
  Without an `uninstall` list the manager falls back to removing exactly the folders it unpacked.
- **Safety rules, enforced when the catalog is built and again when removing**: a delete path must
  be inside a known folder, a wildcard is allowed only in the last part, and it needs at least four
  fixed characters before it (so `*.jar` is refused). Removing warns when another installed mod
  needs the one being removed.

## Running a script from an unpacked archive

Many mods ship a zip with an install script inside. A `run` step can name either a downloaded file
(`file`) or a script inside a folder an earlier step unpacked (`path`), never both. Because that runs
code from an archive, it is held to the same standard as running a downloaded installer:

- The archive's download must be verified (`sha256`, `sha256Asset` or `githubDigest`).
- The path must sit inside a folder that an earlier `extract` step of the same method writes to.
- Only `.exe`, `.bat`, `.cmd` and `.ps1` files can run, with no wildcards and no `..`.
- When it runs, the script must be one of the files that were just unpacked from that archive, so a
  file that was already on the computer at that path is never run.
- Scripts start in their own folder and get a console window of their own. A `.bat`/`.cmd` is started
  with `call`, and a `.ps1` through PowerShell with its execution policy bypassed for that one file.

### Unpacking into a scratch folder: `{temp}`

An `extract` step's `to` (and the matching `run` step's `path`) may start with `{temp}` instead of a
normal token. It is a folder made for that one install, with a fresh name each time, under the
system temp area. Use it for mods whose zip is only an installer package: unpack, run the script,
leave nothing behind.

- It is allowed only for unpacking and for running a script from it. A copy step, a delete step or a
  detect rule that uses it is refused, by the schema and again by the engine.
- The catalog check requires that something runs from every `{temp}` unpack, since the folder is gone
  afterwards.
- All the rules for running a script from an archive still apply (verified download, script type,
  must be one of the files just unpacked).
- The folder is deleted when the install ends, whether it worked or not. Nothing from it is recorded,
  so the Library lists no files to remove later. If the script was only launched and the app cannot see
  it finish, the folder is kept and the result says where it is, so a running installer is not pulled
  out from under itself.
- Nothing is backed up first, because the folder is brand new.

Known limit: if the script fails, the files it came with stay where they were unpacked (nothing is
recorded as installed). There is no automatic rollback yet, and no way yet to run a script when removing.

## Unpacking into shared folders: `merge`

By default an `extract` step first moves every top-level folder or file of the archive that is already
in the destination to a backup, then unpacks a fresh copy. That keeps a folder the mod owns clean, such
as `Mods/RimWorldAccess`. It is wrong for a folder other things live in: a zip with `BepInEx/plugins/Mod.dll`
unpacked into `{game}` would move the player's whole `BepInEx` folder away, with every mod's settings in
`BepInEx/config` and every other plugin. The same goes for MelonLoader's `Mods` and `UserData`, and for
the game's own folders. (Issue #1.)

`"merge": true` on the step unpacks into what is already there instead:

- Only files the archive replaces are backed up, into one backup folder with the same layout.
- The record keeps the files that belong to the mod (`files` beside `roots`): the ones it created, plus
  its own files from an earlier install. A file it replaced that was already there, such as a loader
  someone else installed, is backed up but not counted as the mod's.
- Updating takes out, to a backup, files the earlier version added that the new one no longer has, so
  no stale files are left behind, and tidies away folders that leaves empty.
- Removing without an `uninstall` list moves just the mod's own files and tidies away empty folders.
  An explicit `uninstall` list still wins, as before.
- A `run` step after a merge can only start a file that this install has just written, since the
  folder also holds files that were there before.
- It has no effect when unpacking into `{temp}`, which is always a fresh folder.

## Steam Workshop items without Steam: `workshop`

Some mods are only published on the Steam Workshop. Slay the Spire is the example: ModTheSpire and
BaseMod stopped publishing GitHub releases years ago, and their Workshop items are the current versions.
People with the game from GOG or the Xbox app cannot subscribe to them. Many Workshop items can still be
downloaded by anyone, without an account and without owning the game, through SteamCMD, Valve's own
command-line Steam client (`+login anonymous +workshop_download_item <app> <item>`). Whether a game
allows that is the game's choice; Steam answers "Access Denied" when it does not.

A `workshop` step has an `itemId` and a `to` folder:

- When the plan is made, Steam's public web API (GetPublishedFileDetails, no key needed) is asked about
  the item. It must exist, be public, and belong to the game's Steam app id from the games file. The plan
  shows its title, size and the date it was last updated.
- SteamCMD is downloaded into the app's own folder the first time (the plan says so: it updates itself to
  about 160 MB). It is never the user's own Steam, and it never signs in.
- Integrity: SteamCMD updates itself, so a hash fixed in advance cannot work. Instead, before every run the
  app checks that `steamcmd.exe` carries a valid code signature from Valve (the 2013 copy Valve hands out is
  signed as "Valve", the copy it updates itself to as "Valve Corp."), and deletes it if not.
  The Workshop files themselves are not hash-pinned. They are whatever the author last uploaded, exactly
  what Steam users get when they subscribe.
- The files are added the same way as an unpack with `merge`: only files they replace are backed up, the
  record keeps the files that belong to the mod, and an update takes out files the new version dropped.
- The record keeps each item's last-updated time. The Library asks Steam about all such items in one
  request and shows an update when any of them changed. The date of the newest one is shown as the version.
- Only on Windows for now. `to` cannot be `{temp}` or Steam's own `{workshop}` folder.

## Starting the game with mods: `shortcut`

Some games need a special way to start with mods. Slay the Spire with mods starts ModTheSpire, not the
game. Steam has a "Play With Mods" choice for that, but its window is hard to use with a screen reader,
and copies from elsewhere have no such choice at all. A `shortcut` step makes a Windows shortcut:

- `path` is where it goes, ending in `.lnk`, usually `{startmenu}/Name.lnk`. One already there is backed
  up first.
- `target` must be an `.exe` inside `{game}`, and must exist when the shortcut is made.
- `args` are passed as they are, except that an argument starting with a path token, such as
  `{game}/ModTheSpire.jar`, becomes the real path. Such a file must be there when the shortcut is made
  (an earlier step of the same install may download it), so a way of installing that does not fit this
  copy of the game fails with a clear message instead of leaving a shortcut that does nothing.
  `workDir` defaults to the target's folder.
- A shortcut is not tracked as an installed file. Remove it with a `delete` step in `uninstall`.

For the Steam version, Slay the Spire's shortcut runs `mts-launcher.jar`, the same command as Steam's
"Play With Mods". It asks Steam where ModTheSpire is and writes the `steam_appid.txt` that ModTheSpire
needs to find Workshop mods, so it should not be skipped.

Without Steam, the shortcut runs `ModTheSpire.jar` directly and also passes
`-Djavax.accessibility.assistive_technologies=com.sun.java.accessibility.AccessBridge` to the game's own
Java, which turns on Java Access Bridge for the ModTheSpire window. An installed NVDA (2019.3 and later)
already turns the bridge on for every Java program when it starts, by writing the same setting to
`~\.accessibility.properties` that `jabswitch -enable` writes, so for most people this changes nothing. It
helps when the bridge is not on already, such as with a portable copy of NVDA. The Steam version cannot do
this: `mts-launcher.jar` starts ModTheSpire as a second Java program and does not pass the option on.

## Still open

1. **ModsConfig.xml merging.** For now it is replace-with-backup-and-confirm.
   A smarter merge would need game-specific code, which we are avoiding.
2. **Platforms.** `platforms` is required. A mod whose platform support is unknown
   has to guess; consider an "unverified" marker later.
3. **RimWorld Access build: resolved.** It follows the rolling `dev` tag, as the
   project owner confirmed. The older versioned `v1.1.0` release is ignored.
4. **Windows-only paths and Steam detection** are not in the schema yet; that is
   app work (finding `{game}`).
5. **Dependencies of dependencies** are rejected by the validator for now.
