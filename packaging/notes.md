The first packages of yyfs, for trying it out. Keep another copy of files that matter to you.

| File | For |
| --- | --- |
| `yyfs-hub_…deb` | the small public server: web client, login, TURN |
| `yyfs-worker-….zip` | in place of that server: a Cloudflare Worker, see the README in it |
| `yyfsd_…deb` | the NAS |
| `yyfs_…deb` | a Linux computer: your files as a folder |
| `yyfs-…-mac.zip` | a Mac with macOS 13 or later, Apple silicon or Intel |
| `yyfs-…-iphone-unsigned.ipa` | an iPhone with iOS 17 or later; has to be signed with your Apple ID first, see the README |

`amd64` is for Intel and AMD, `arm64` for ARM. The packages are for Debian 12 or later and Ubuntu 24.04 or later. Example settings are in `/usr/share/doc/yyfs-hub` and `/usr/share/doc/yyfsd`; the README says how to set everything up.

**The Mac app is experimental.** It is not signed with an Apple developer certificate, so macOS stops it the first time: allow it in System Settings > Privacy & Security. Then turn on yyfs in System Settings > General > Login Items & Extensions. Your files are then in the Finder's sidebar and in `~/yyfs`. Everything is tested automatically on macOS 15 with Apple silicon, including the folder itself; on Intel it is only built, not tested. The test Macs have macOS's System Integrity Protection turned off, so please report anything that macOS blocks on yours.

**The iPhone app is a test version.** It is tested on a simulated iPhone, not on real ones; backup while the app is closed is not tested yet. Update the NAS to 0.1.7 or later before you use "Free Up iPhone Space", and keep another copy of your photos.

License: AGPL-3.0. The source code is attached below.
