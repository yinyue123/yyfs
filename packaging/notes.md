The first packages of yyfs, for trying it out. Keep another copy of files that matter to you.

| File | For |
| --- | --- |
| `yyfs-hub_…deb` | the small public server: web client, login, TURN |
| `yyfsd_…deb` | the NAS |
| `yyfs_…deb` | a Linux computer: your files as a folder |
| `yyfs-…-mac.zip` | a Mac with macOS 13 or later, Apple silicon or Intel |

`amd64` is for Intel and AMD, `arm64` for ARM. The packages are for Debian 12 or later and Ubuntu 24.04 or later. Example settings are in `/usr/share/doc/yyfs-hub` and `/usr/share/doc/yyfsd`; the README says how to set everything up.

**The Mac app is experimental.** It is not signed with an Apple developer certificate, so macOS stops it the first time: allow it in System Settings > Privacy & Security. Then turn on yyfs in System Settings > General > Login Items & Extensions. The automatic tests cover its syncing code and login, but not yet the folder in the Finder.

License: AGPL-3.0. The source code is attached below.
