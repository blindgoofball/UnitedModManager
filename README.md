# United Mod Manager

A manager for accessibility mods that make mainstream games playable for blind players. Search the
list, install a mod, and keep it up to date, without hunting through GitHub releases and separate
instructions for each one.

**Status: early development.** It runs on Windows and has been tried by hand with a small number of
mods. You can run it from source or build a Windows installer yourself (see below); there is no
published release yet. Expect rough edges, and please report them.

## What it does

- **Home**: the newest mod releases, with dates taken from GitHub. The mod list itself is also
  downloaded from this repository, so new mods appear without updating the app. It works offline
  too, using the last list it downloaded.
- **Browse**: search the catalog, filter by game, sort by name or by rating, and read about each mod.
- **Ratings and reviews**: each mod's page shows its average rating out of 5 and what people wrote, from
  the Nibble Nerds website. Reading needs no account, and nothing about you is sent. If the website can't
  be reached, the last ratings the app saw are shown and marked as possibly out of date.
- **Account and your own reviews**: sign in on the Account page with your Nibble Nerds account to rate a
  mod from 1 to 5 stars, with optional written text. You can change or delete your own review at any time.
  Accounts are created and managed on the website. Your password is sent once to the website's sign-in
  and never kept; the app keeps only a sign-in token, encrypted with your operating system's secure
  storage (if the computer can't do that, you sign in again each time). Changing your password on the
  website signs the app out. Admin accounts can delete other people's reviews.
- **Library**: the games found on your computer and the mods for them. Games are found through
  Steam or their usual folders. For anything else, you choose the folder yourself.
- **Install**: you review a plain-language list of exactly what will happen before anything runs.
  Downloads are checked against the hash the author published, files that would be replaced are
  backed up first, and installers that open their own window are supported.
- **Remove**: files are moved to a backup folder rather than erased.
- **Submit a mod**: know a mod that is missing? A guided form writes the catalog entry for you and
  helps you send it, so you do not need to know the file format.
- **Recognises what you already have**: mods that came from the Steam Workshop or that you copied
  in by hand are listed too, and dependencies you already have are not installed again.

It is built to work with screen readers: real headings, labelled controls, focus that moves to
the page heading when you change pages, and progress announced a step at a time.

## Supported mods so far

| Mod | Game |
| --- | --- |
| [United Minecraft](https://github.com/Blindgoofball/United-Minecraft) | Minecraft: Java Edition |
| [RimWorld Access](https://rimworldaccess.com/) | RimWorld |

Harmony, which RimWorld Access needs, is handled automatically as a dependency.

## Running it

You need [Node.js](https://nodejs.org/) 22 or newer.

```powershell
npm install
npm start
```

### Building the installer

```powershell
npm run dist
```

This makes `release/United-Mod-Manager-Setup-<version>.exe`, a standard step-by-step Windows installer:
it asks whether to install just for you or for everyone on the computer (only "everyone" needs
administrator rights), shows the license, lets you choose the folder, and ends with a box to start the
app. It adds a Start menu entry. Removing it later does not delete your settings or your list of
installed mods. The version comes from `package.json`. The installer is not code-signed yet, so Windows may warn that it comes from
an unknown publisher. Only one copy of the app can run at a time; opening it again brings the running
window forward.

To publish a build: set `version` in `package.json`, commit, then push a matching tag
(`git tag v0.1.0` and `git push origin v0.1.0`). A workflow builds the installer and attaches it, with
its SHA-256, to a **draft** release that you look over and publish by hand. The icon is a plain
placeholder; replace `build/icon.ico` and `build/icon.png` (or run `npm run icon` to redraw it).

### Updating the app

An installed copy looks for a newer version a few seconds after it starts, and the Home page has an
"App updates" section with a button to check again. It reads `latest.yml` from the newest published
release of this repository, so **publishing the draft release is what offers the update**. The app
never downloads, installs, or restarts by itself: it says a version is available, downloads only when
you press the button, and installs only when you press "Restart and install". The download is checked
against the hash in `latest.yml` before it is used. Running from source (`npm start`) never checks.
The installer is not code-signed, so the hash only protects against a damaged download; it does not
prove who published it.

To test it without publishing: put a newer build's `latest.yml` and installer in a folder, serve it
(not on port 5060 or 5061, which Chromium blocks), and start an installed or packaged copy with
`UMM_UPDATE_URL` set to that address (`http` or `https`).

Other useful commands:

```powershell
npm test            # build, then run the automated tests
npm run catalog     # check every mod file in the catalog
```

To try the reviews against a website running on this computer, set `UMM_REVIEWS_URL` (for example
`http://localhost:5000`) before `npm start`. Plain `http` is accepted only for this computer.

`npm test` skips a few tests that briefly open real console windows. To include them, set
`UMM_WINDOW_TESTS=1` first.

## Adding a mod

**The easy way:** open **Submit a mod** in the app. Answer a few questions about the mod, and the app
writes the catalog entry, checks it with the same rules as the automatic check below (including that
the files you named really exist in the GitHub release), and helps you send it: copy it, save it as
a file, or open GitHub with the file already filled in so you can follow its prompts to a pull request.

**By hand:** the list of mods is a folder of small JSON files, one per mod, so adding one means
adding one file.

1. Fork this repository.
2. Add `catalog/mods/<your-mod-id>.json`. The file name must match the `id` inside it. Copy an
   existing file from [catalog/mods](catalog/mods) as a starting point.
3. Run `npm run catalog`. It checks your file and tells you in plain words what is wrong.
4. Open a pull request. Automatic checks run on it, and any problem shows up on your file.

Once your change is merged, a new mod list is published automatically, and the app picks it up
the next time it starts. Nobody has to release a new version of the app to add a mod.

A mod file describes where its releases come from, how to install it (a list of steps such as
download, unpack, run an installer), how to recognise it on a computer, and how to remove it.
The rules are in [catalog/schema/mod.schema.json](catalog/schema/mod.schema.json), and the reasoning
behind them is in [docs/schema-design.md](docs/schema-design.md).

Some things the checker insists on, to keep users safe:

- Anything that is downloaded and then run must be verified with a hash.
- A script from inside a zip may be run only if the zip is verified by hash, the script is a
  `.exe`, `.bat`, `.cmd` or `.ps1` inside the folder the zip unpacks into, and it is one of the files
  that were just unpacked.
- The zip may unpack into `{temp}`, a scratch folder made for that one install and deleted when it ends,
  so a mod that only ships an installer package leaves nothing behind. `{temp}` is allowed only there.
- Anything that could overwrite a user's file must make a backup first.
- Removal steps may only touch folders the manifest names, and a wildcard like `*.jar` is
  refused because it could match far more than the mod's own files.

A game does not need its own file. Its name is written in each mod's file. An optional file in
[catalog/games](catalog/games) adds details that help find the game automatically, such as its
Steam id.

## Project layout

| Folder | Contents |
| --- | --- |
| `catalog/` | Mod and game files, and the JSON Schemas that check them |
| `src/` | The app: main process, installer engine, and the window |
| `test/` | Automated tests |
| `scripts/` | Catalog checker, and scripts that drive the real app for manual checks |
| `docs/` | Design notes |

## Known limits

- Windows only for now. Some Mac and Linux paths are in the catalog but untested.
- Games are found through Steam or fixed folders. GOG and Epic copies need their folder chosen by hand.
- Installers that must run as administrator are not supported yet.
- The app only checks for a new mod list when it starts and when you press Refresh on Home.

## License

[GNU General Public License v3.0](LICENSE).
