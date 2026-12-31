# yyfs backend plan

## Programs, all in C
- **`yyfs-hub`**, on a public server: login, signaling, STUN and TURN, and it serves the web client over HTTPS. It never stores your files.
- **`yyfsd`**, on the NAS at home: files, sync, media, terminal, downloads. It connects out to the hub, so no router port is opened.
- **`libyyfs`**, a C library in the five native clients: WebRTC, protocol, cache, sync. Only the UI is written per platform.

## Connection
- The NAS pairs with the hub by one-time code and each client logs in to it. Login needs a password, and an authenticator app code for users who turned that on (`yyfs-hub twostep NAME on`). ICE then tries LAN, then hole punching, then TURN.
- You can add many TURN servers, pick one or leave it on automatic, and switch while connected (ICE restart).
- Copied from RemoDroid: `rtc/`, `common/`, `third_party/`, and the login, signaling and TURN parts of `server/`.
- That code needs changes: it serves one session at a time, can only make offers, uses only the first TURN server, and has no ICE restart.
- It also has TURN over UDP only. Offices often block UDP, so I add TURN over TCP (port 3478) and over TLS (port 443), in both the hub and `libyyfs`.
- Order tried: direct, TURN over UDP, TURN over TCP, TURN over TLS. The client shows which one is in use.
- The hub's web page and TURN over TLS share port 443: the hub looks at the first decrypted bytes to tell them apart.
- Data is encrypted end to end, so TURN cannot read it. Native clients also remember the NAS key, so a hacked hub cannot impersonate it. The web client has to trust the hub.
- Separate channels for control, terminal, media and bulk files, so a large copy does not freeze the terminal.

## Files and sync
- The NAS keeps ordinary files in ordinary folders. yyfs uses no database, only plain files. If all yyfs metadata were lost, your current files would still open normally.
- Each top folder holds its own metadata in a hidden `.yyfs` folder: `{user}/Photos/.yyfs`, `{user}/Movies/.yyfs`, `{user}/Documents/.yyfs`, and the same for Projects and Downloads.
- `.yyfs` is laid out like `.git`:
  - `index/`: one small file per large file (1 MB or more), with its size, date and block hashes. The list of names is read from the folders themselves, so there is nothing that can disagree with them.
  - `objects/ab/cdef…`: blocks of old versions, named by their hash, so the same block is stored once.
  - `versions/`: one small file per old version, listing its blocks, like a git tree.
  - `config`: settings for this folder, such as backup targets.
  - `thumbs/`: thumbnails and previews.
- Unlike git, `objects/` holds only blocks from old versions, not a second copy of current files. Otherwise every movie would take double the space.
- Every metadata file is written to a temporary file, flushed to disk, then renamed. After a crash you have the old or the new version, never half of one.
- Each `index/` file has a checksum. A damaged or missing one affects one file only, and yyfs makes it again by reading that file.
- `yyfsd` keeps the list of names in memory, so listing and search stay fast.
- Copying a top folder, including the hidden `.yyfs`, to another disk or NAS keeps its settings and old versions.
- The client cache keeps its list of files waiting to upload in plain files too, written the same way.
- `objects/`, `versions/` and `config` cannot be rebuilt, so they are plain files, and are included when you back up the whole folder.
- `.yyfs` is hidden in all clients and in the mount, and cannot be changed from there.
- Moving a file between top folders moves its metadata and old versions too.
- Accounts and paired devices are not tied to a folder, so they stay in `yyfsd`'s own config folder.
- Files are cut into blocks by content (about 64 KB) and hashed. As in git, only blocks the other side lacks are sent.
- Uploads go to a temporary file, are checked, then renamed. A dropped connection resumes where it stopped.
- If two computers change the same file, both copies are kept. Old versions stay 30 days (`objects/` and `versions/`; not built yet, they come with the backups in step 3).
- Mount at `~/yyfs`: FUSE on Linux, Cloud Files on Windows, File Provider on Mac (macOS puts it in `~/Library/CloudStorage`, so I add a link).
- Cache target is 1 GB. Files larger than 1 GB are supported, and the cache may go over 1 GB to hold them.
- A cached copy is removed when it has not been used for 7 days, or when the total is over 1 GB (least recently used first).
- In both cases it must be safe first: the NAS has confirmed the same hash is saved on its disk, and the file is not open. Otherwise it stays, even over 1 GB.
- The most recently used file is kept even if it alone is over 1 GB, until 7 days pass or another file is opened. This avoids downloading it again each time.
- Removing a cached copy never deletes the file on the NAS. It still shows in the folder and downloads again when opened.
- If the computer's disk is nearly full, yyfs warns you and does not start the download.
- Opening a cold file downloads it with a progress bar: in Explorer and Finder, and in the yyfs tray window on Linux.
- `node_modules`, `.next`, `__pycache__` and `.venv` stay on the computer that made them; you can add names. `build` and `dist` are synced, since people also use these names for their own folders.
- System files such as `.DS_Store` and `._*` (Mac), and `Thumbs.db` and `desktop.ini` (Windows), stay on the computer that made them and are not synced.

## Extra copies of important files
- Right-click a file or folder, choose **Back up to…**, and pick one or more computers. The web client can set this too, but cannot be a target.
- Each Windows, Mac or Linux client sets its own backup folder and size limit in Settings. This is separate from the 1 GB cache and is never cleaned by the cache rules.
- Runs at night (default 01:00 to 06:00, adjustable), when the network is idle, and pauses if you start using it. **Back up now** is also available.
- Only changed blocks are sent. The copy is checked by hash before it counts as done.
- If the target is off or asleep, the backup waits and runs when it is next online. You get a warning after 3 days without a good backup.
- Keeps the last 7 daily and 4 weekly versions. Deleting or damaging the original does not delete the backups.
- Databases: copying one while it is being written can give a broken copy. If your own apps use SQLite files, `yyfsd` copies them with SQLite's backup function. For PostgreSQL and MySQL, a dump command you set runs first and the dump is backed up.
- Backups can be encrypted, for example on an office computer. **Restore** picks a version and never overwrites the current file without asking.

## Photos, movies, downloads, terminal
- Photos: the NAS makes a thumbnail and a 2048 px preview. The original loads only when you click **Original**.
- Movies: played as is if the browser can. Otherwise, or when a lower resolution is chosen in the player, FFmpeg converts while you watch and starts anew where you jump to. The resolution is chosen by hand; following the network speed by itself comes later.
- Encoding is in software now. The GPU (VAAPI, Quick Sync, NVENC) comes once it can be tested on the real NAS, with software as the fallback. Clients decode in hardware, then software.
- Phone backup: skips photos already on the NAS and resumes. Android runs in the background; iOS limits background time, so large backups need the app open.
- BT: `yyfsd` controls Transmission as a separate process, since the good BT libraries are C++. Add a magnet link or file from any client. Downloads are hidden until complete, then move to Downloads under a free name and are no longer shared with others.
- Terminal: a real shell as the user yyfsd runs as, root too. It keeps running if the connection drops.

## People
- The owner paired the NAS. They invite others in Settings > Users: a link that works once, for 7 days. The person opens it, and chooses a password.
- Everyone has their own Documents, Photos and so on in `<root>/<user>/`, and all see one Family folder, `<root>/.family/`. The hub decides who may connect; the NAS keeps the folders apart.
- Only the owner gets the terminal, since a shell runs as the user of `yyfsd` and can read everyone's files. This separation is made by `yyfsd`, not by encryption or Linux users.

## Clients
- Web: the current Next.js app, with `lib/fs.ts` and `lib/shell.ts` connected to WebRTC. Mac and iPhone: Swift. Android: Kotlin. Windows: C++ with WinUI. Linux: C with GTK.

## Languages and files
File counts are estimates, headers included. Third-party libraries are not counted.
- `common/` and `rtc/`, shared: C, about 40 files, most copied from RemoDroid and then changed.
- `hub/`: C, about 15 files, most based on RemoDroid's `server/`.
- `nas/` (`yyfsd`): C, about 30 files, nearly all new.
- `libyyfs/`: C, about 20 files, new.
- Web: TypeScript, about 10 files added or changed in the current app.
- Linux client: C with GTK and FUSE, about 15 files.
- Windows client: C++ with WinUI and Cloud Files, about 25 files.
- Mac and iPhone clients: Swift, about 45 files, with much of the code shared by both.
- Android client: Kotlin, plus a small C bridge to `libyyfs`, about 30 files.
- Tests: C and JavaScript, about 15 files.
- Total: about 245 files, of which about 105 are the C backend and shared library.

## Order; each step ends with something you can use
1. Hub, NAS and WebRTC changes, with two-factor login. Test LAN, hole punching, TURN over UDP, TCP and TLS, and switching. Also test with UDP blocked by a firewall rule.
2. Web client: files, terminal, photos. Then movies and BT.
3. Block sync and cache in `libyyfs`, and with it the Linux client (FUSE mount and settings window), since it can be built and tested completely on the development machine. Then the Mac app with the disk mount, and backup to another client, including a restore test with a live database. Test by cutting the network mid-write, editing on two machines, opening a file over 1 GB, and checking that unsynced files are never removed.
   - Done: block sync, cache, working offline, and the Linux app as a program for the terminal (`yyfs login`, `mount`, `status`).
   - Done: the Mac app with the folder in the Finder. Still missing there: the limits of 1 GB and 7 days (macOS decides), a developer certificate, tests on Intel.
   - Next: backup to another client, old versions, and the Linux settings window.
4. The phones: iPhone and Android, with photo backup and movies.
   - Written: the iPhone app (`ios/`): photo backup, one library, freeing up space, files, movies, and documents in the web editors. Missing: albums, the Files app of iOS, uploads by iOS while the app is closed (that needs a web address to send to, so photos would pass through the hub unencrypted).
5. The Windows client. All six platforms are part of the plan; until its app is ready, each uses the web client.

## Not included
- Mail, App Store and Docker control, and formatting drives or RAID. `yyfsd` uses a folder you choose.

## Limits here
- This machine can test the hub, NAS, web and Linux parts. Its GPU is virtual, so hardware encoding needs your real NAS. Mac and iPhone apps need a Mac with Xcode: GitHub Actions builds and tests the Mac app on one.

## Assumptions, until corrected
- The NAS is x86-64 Debian with an Intel GPU.
- The hub is one small public Linux server with a domain and port 443 free.
- There is a paid Apple Developer account. Without it, the Mac mount and iPhone install are very limited.
- If the hub is down, clients at home cannot connect either, because both sides must log in first.
