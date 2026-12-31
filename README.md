# yyfs

Web interface for a network attached storage server. On a large screen it looks and works like a desktop with windows and a Dock. On a phone-sized screen it becomes a home screen with full-screen apps, a window switcher and a floating ball.

Without the backend, files live in the browser (IndexedDB), and hardware figures are samples.

## Run

```sh
bun install
bun run dev        # development, http://localhost:3000
bun run build && bun run start
```

`bun run samples` regenerates the bundled wallpapers and sample files. It needs Google Chrome (set `CHROME` to its path if it is not at `/usr/bin/google-chrome`).

## Layout

| Path | What it holds |
| --- | --- |
| `apps/` | One file per app, plus `meta.ts` (names, sizes) and `views.ts` (lazy loading) |
| `apps/office/` | Word, Excel and PowerPoint, using the BetterOffice editors |
| `components/` | Window frame, desktop, phone, overlays, icons, shared controls |
| `components/Setup.tsx` | Setup assistant shown on first use, and from Settings → About |
| `lib/fs.ts` | File layer. Every app reads and writes through it |
| `lib/store.ts` | Window manager and settings |
| `lib/catalog.ts` | Software listed in the App Store |
| `lib/engine.ts` | Installed software, downloads, containers and volumes (simulated) |
| `lib/metrics.ts` | Load figures for Monitor and Docker (simulated) |
| `lib/guides.ts` | Buying and software guides for News, and the hardware finder |
| `lib/shell.ts` | Commands for the simulated terminal |
| `lib/mock.ts` | Sample hardware figures |

## Connecting a server

- Monitor: replace `sample` and `history` in `lib/metrics.ts` with readings the server collects and stores.
- News: `/news` is public on purpose, so people can read it before signing in. Keep it free of anything private.
- Setup: `components/Setup.tsx` checks the owner’s password but does not keep or send it. Create the account on the server there, and build the drive pool from the chosen level.
- Files: replace the internals of `lib/fs.ts`.
- Terminal: replace `run` in `lib/shell.ts` with a connection to a real shell.
- App Store and Docker: replace the actions in `lib/engine.ts`. Controlling Docker means controlling the whole server, so add sign-in first.
- Mail: `apps/Mail.tsx` keeps its data in local storage. Notes are Markdown files in `Documents/Notes`, on the web and on the iPhone.
- Storage, network and users: replace `lib/mock.ts`.

## Shortcuts

`Ctrl/⌘ K` search, `F3` all windows, `Alt W` close window.

## Backend

Written in C. The plan is in [backend.md](backend.md). Working so far: connecting; files, photos, movies and the terminal in the web client; the NAS as a folder on Linux and Mac. Served by `yyfs-hub`, the web client asks you to sign in and works on the NAS. Started with `bun run dev` or `bun run start`, it works on sample files in the browser.

| Program | Runs on | Does |
| --- | --- | --- |
| `yyfs-hub` | a small public server | serves the web client, login with a password and, if turned on, an authenticator code, introduces clients to the NAS, relays (TURN over UDP, TCP and TLS) when they cannot connect directly |
| [`worker/`](worker/README.md) | Cloudflare | the same as `yyfs-hub` as a Cloudflare Worker, for those without a server |
| `yyfsd` | the NAS | files, small versions of photos, movie conversion with FFmpeg, BitTorrent with Transmission, terminal |
| `yyfs` | a Linux computer | shows your files as a folder, also offline; sends only what changed |
| `yyfs.app` | a Mac | the same in the Finder, with a menu bar item |
| `yyfs-cli` | anywhere | pairs a NAS and tests the connection |

```sh
make                    # build/yyfs-hub, build/yyfsd, build/yyfs-cli; needs only gcc and make
                        # and build/yyfs, if libfuse3-dev and pkg-config are installed
bun run build:hub       # the web client as plain files in out/, for the hub's web_root
make test               # hub, NAS, clients and Chrome on this machine
sudo node tests/web.mjs # the web client in Chrome: files, terminal, photos, movies
sudo node tests/mount.mjs # the Linux app: sync, offline, crashes, cache
make build/keep && build/keep # the store of the Linux and Mac apps, without a network
sudo tests/nat.sh       # two NATs, blocked UDP and a dropped line, in network namespaces
```

To let an AI agent such as Codex install it, give it `.agents/skills/yyfs-install/SKILL.md`. By hand, starting from the files in `deploy/`:

1. On the public server: edit `hub.ini`, copy `out/` to its `web_root`, run `yyfs-hub adduser anna`, start `yyfs-hub`. To also ask for a code from an authenticator app: `yyfs-hub twostep anna on`.
2. Open `https://hub.example.com` and sign in. It shows the command to run on the NAS.
3. On the NAS: put your user name in `yyfsd.service`, make `/etc/yyfs/nas.ini` and `/srv/yyfs` belong to that user, run the command as that user, start `yyfsd`. The page continues by itself.
4. For photos and movies install `ffmpeg`, for BitTorrent `transmission-daemon` version 4. `yyfsd` runs its own copy, so turn the system's one off: `sudo systemctl disable --now transmission-daemon`. Forward the port in `[bt]` on your router for better speed.

To let your family in, open Settings > Users, type a name and send the person the link. They get their own folders and the shared Family folder, but no terminal.

A NAS with very many folders needs more watches: `fs.inotify.max_user_watches`. For fast transfers over long distances, set `net.core.rmem_max=4194304` on the NAS.

### The folder on a Mac

Download `yyfs-…-mac.zip` from Releases, or run `make` on a Mac with Xcode, and put `yyfs.app` into Applications. It is not signed with an Apple developer certificate, so macOS stops it the first time: allow it in System Settings > Privacy & Security. Log in from the menu bar, then turn on yyfs in System Settings > General > Login Items & Extensions. Your files are in the Finder's sidebar and in `~/yyfs`. "Open Desktop" in the menu bar shows the web desktop in a window.

macOS decides how long it keeps copies of files, so the cache settings below do not apply to them. Leave the menu bar app running: it wakes the sync when macOS has put it to sleep.

GitHub Actions builds the app and tests it on a Mac against a real hub and NAS, which run in a small Linux VM (`tests/mac.mjs`, `tests/vm/`).

### The iPhone app

Photos, files, movies and Word, Excel and PowerPoint documents in one app, for iOS 17 or later. The title at the top switches between them.

Photos and videos go to `Photos/<year>/<month>` on the NAS by themselves, in full quality, and show in one library with what is already there. "Free Up iPhone Space" in the account page then replaces them on the phone by small copies, or removes them. Before that the NAS reads its copy from the disk and compares it. iOS decides when an app may work in the background, so keep yyfs open for the first backup.

Apple lets an iPhone run only apps that are signed for it. On a Mac with Xcode: open `ios/yyfs.xcodeproj`, choose your Apple ID as the team under Signing & Capabilities and a bundle identifier of your own, connect the iPhone and press Run. With a free Apple ID the app has to be installed again every 7 days; with a paid developer account it lasts, and TestFlight can give it to others. `yyfs-…-iphone-unsigned.ipa` in Releases is the same app for tools that sign it with your Apple ID.

### The folder on a Linux computer

```sh
sudo apt install fuse3
yyfs login https://hub.example.com anna   # asks for the password
yyfs mount                                # your files are in ~/yyfs; deploy/yyfs.service starts it at login
yyfs status                               # connection, what is still to be sent, transfers
```

You can go on working without a connection; changes are sent when the NAS is back. Files you have not opened yet are not on the computer, so those need a connection. If a file was changed in two places, you find both, one with "conflict" in its name.

Copies are removed when they were not used for 7 days, or when all of them together exceed 1 GB, but never before the NAS has the file. To change this, edit `~/.config/yyfs/client.ini`:

```ini
[cache]
size_mb = 1024
keep_days = 7
[sync]
; more names that stay on this computer, besides node_modules, .next, __pycache__, .venv and system files
local = target .gradle
```

Copies and unsent changes are in `~/.local/share/yyfs`. Do not delete it while `yyfs status` shows something to send. Links (`ln -s`) are not possible in the folder.

## License

Copyright (C) 2026 YinYue

yyfs is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only), without any warranty. If you give yyfs to others, changed or not, you must offer them its complete source code under the same license. The same is true if you let others use a version you changed over a network. For other terms, ask the author.

The libraries in `third_party/` and the npm packages keep their own licenses.
