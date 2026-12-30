# yyfs

Web interface for a network attached storage server. On a large screen it looks and works like a desktop with windows and a Dock. On a phone-sized screen it becomes a home screen with full-screen apps, a window switcher and a floating ball.

The front end is not connected to the backend yet: files live in the browser (IndexedDB), and hardware figures are samples.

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
- Mail, notes: `apps/Mail.tsx` and `apps/Notes.tsx` keep their data in local storage.
- Storage, network and users: replace `lib/mock.ts`.

## Shortcuts

`Ctrl/⌘ K` search, `F3` all windows, `Alt W` close window.

## Backend

Written in C. The plan is in [backend.md](backend.md); step 1 (connecting) is built, and the web interface does not use it yet.

| Program | Runs on | Does |
| --- | --- | --- |
| `yyfs-hub` | a small public server | login with password and authenticator code, introduces clients to the NAS, relays (TURN over UDP, TCP and TLS) when they cannot connect directly |
| `yyfsd` | the NAS | accepts clients over WebRTC data channels |
| `yyfs-cli` | anywhere | pairs a NAS and tests the connection |

```sh
make                 # build/yyfs-hub, build/yyfsd, build/yyfs-cli; needs only gcc and make
make test            # hub, NAS, clients and Chrome on this machine
sudo tests/nat.sh    # two NATs, blocked UDP and a dropped line, in network namespaces
```

Set up, starting from `deploy/hub.ini` and the two `.service` files:

```sh
yyfs-hub adduser anna                          # on the public server; prints the authenticator key
yyfs-cli login https://hub.example.com anna    # anywhere
yyfs-cli code home                             # prints the command to run on the NAS
yyfs-cli test home                             # path, delay and speed
```
