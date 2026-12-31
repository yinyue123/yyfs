---
name: yyfs-install
description: Download, install, configure, check, update or repair yyfs (yyfs-hub on a public server, yyfsd on a NAS, and the Linux and Mac apps). Use when someone asks to install, deploy or set up yyfs. Not for changing the yyfs source code.
---

# Install yyfs

yyfs shows the files on a NAS in a web browser and as a folder on a computer.

| Part | Package | Machine |
| --- | --- | --- |
| hub | `yyfs-hub` | a small Linux server with a public IP address and a domain name |
| NAS | `yyfsd` | the Linux machine that holds the files; needs no public address |
| Linux app | `yyfs` | a Linux computer (optional) |
| Mac app | `yyfs-VERSION-mac.zip` | a Mac with macOS 13 or later (optional) |

Install the hub first, then the NAS, then the apps. A browser is enough to use yyfs.

## Rules

- Find out which machine you are on and which part belongs there. Do not install the hub on the NAS unless the user wants that.
- Use `sudo` only where it is shown. `yyfsd` runs as the user the user chooses. root works too: the web terminal is then a root shell.
- If `/etc/yyfs/hub.ini` or `/etc/yyfs/nas.ini` exists, yyfs is already set up: do not replace it. Copy it to a backup with mode 600, then change only what is needed.
- Never print, log or send these files whole. They hold password hashes, login keys and the NAS's secret.
- Passwords, authenticator keys and codes are for the user only. Let the user run the steps marked **user** in their own terminal.
- Ask before you change a firewall, DNS, or stop another service.

## 1. Ask the user first

1. The domain for the hub, for example `files.example.com`.
2. A user name for yyfs: letters, digits, dots, dashes, underscores.
3. How to reach each machine (SSH), and which user on the NAS `yyfsd` shall run as. The files belong to that user, and the web terminal is their shell. A normal user or root.
4. Whether something already uses ports 80 or 443 on the public server.

## 2. Check each machine

```sh
. /etc/os-release; echo "$PRETTY_NAME"; dpkg --print-architecture; ps -p 1 -o comm=
```

Needed: Debian 12 or later or Ubuntu 24.04 or later, `amd64` or `arm64`, and `systemd`. Other systems: build from source, see the README in the repository.

## 3. Download

Releases: https://github.com/yinyue123/yyfs/releases. They are pre-releases, so `/releases/latest` does not work. This skill was written for 0.1.8; use a newer version if the page has one. Do not use 0.1.0.

Set `PKG` to `yyfs-hub`, `yyfsd` or `yyfs`:

```sh
V=0.1.8 PKG=yyfs-hub A=$(dpkg --print-architecture)
D=$(mktemp -d); chmod 755 "$D"; cd "$D"
curl -fLO "https://github.com/yinyue123/yyfs/releases/download/v$V/${PKG}_${V}_$A.deb"
curl -fLO "https://github.com/yinyue123/yyfs/releases/download/v$V/SHA256SUMS"
sha256sum -c --ignore-missing SHA256SUMS      # must say OK
sudo apt-get update && sudo apt-get install -y "./${PKG}_${V}_$A.deb"
```

Installing does not start anything.

## 4. The hub, on the public server

No server? `yyfs-worker-VERSION.zip` runs it on Cloudflare instead: follow the README in it, then go on with step 5.

**Before:** the domain's A record must point to this server's public IPv4 address (`getent ahostsv4 DOMAIN`). Remove an AAAA record that does not lead here. Ports 80 and 443 must be free (`sudo ss -lntp`). If a web server uses them, stop and discuss it with the user.

Open in the server's firewall **and** the cloud provider's firewall:

- TCP 80, 443, 3478
- UDP 3478 and 49152-49252

Configure. Replace the first two values:

```sh
DOMAIN=files.example.com
IP=198.51.100.7            # the public address, also if the server is behind the provider's NAT
sudo install -d -m 755 /etc/yyfs
sudo test -e /etc/yyfs/hub.ini || sudo install -m 600 /usr/share/doc/yyfs-hub/hub.ini /etc/yyfs/hub.ini
sudo sed -i "s/^host = hub.example.com/host = $DOMAIN/; s/^domains = hub.example.com/domains = $DOMAIN/; s/^public_ip = 203.0.113.10/public_ip = $IP/" /etc/yyfs/hub.ini
sudo grep -E '^(host|domains|public_ip)' /etc/yyfs/hub.ini
sudo yyfs-hub -t           # must say: configuration OK
```

The hub gets and renews a Let's Encrypt certificate by itself. For a certificate of your own, turn `[acme]` and `domains` into comments with `;` and remove the `;` from the `[tls]` part.

**User:** make the account. It asks for a password of at least 6 characters:

```sh
sudo yyfs-hub adduser NAME
```

Login needs only the name and the password. Two-step login is off; do not turn it on unless the user asks. Then the **user** runs `sudo yyfs-hub twostep NAME on`, enters the key it shows in an authenticator app, and reloads the hub. `off` turns it off again.

Start and check:

```sh
sudo systemctl enable --now yyfs-hub
systemctl is-active yyfs-hub
sudo journalctl -u yyfs-hub -n 30 --no-pager       # the certificate can take a minute
curl -sS -o /dev/null -w '%{http_code}\n' "https://$DOMAIN/"      # 200
```

Go on only when the last command gives 200, also from another machine.

## 5. The NAS

Log in as the user `yyfsd` shall run as. Install `yyfsd` as in step 3. apt also installs `ffmpeg` (photos, movies) and `transmission-daemon` (BitTorrent, needs version 4). yyfsd runs its own Transmission. If the system's one is running, ask whether the user needs it; if not:

```sh
sudo systemctl disable --now transmission-daemon
```

Configure:

```sh
ME=$(id -un) G=$(id -gn)
sudo install -d -o "$ME" -g "$G" /etc/yyfs /srv/yyfs
sudo install -d -m 700 -o "$ME" -g "$G" /var/lib/yyfs
sudo test -e /etc/yyfs/nas.ini || sudo install -m 600 -o "$ME" -g "$G" /usr/share/doc/yyfsd/nas.ini /etc/yyfs/nas.ini
sudo mkdir -p /etc/systemd/system/yyfsd.service.d
printf '[Service]\nUser=%s\n' "$ME" | sudo tee /etc/systemd/system/yyfsd.service.d/user.conf
sudo systemctl daemon-reload
```

To keep the files on another disk, change `root` under `[files]` in `/etc/yyfs/nas.ini`. That folder must exist and belong to the same user. A user's files are in `/srv/yyfs/<yyfs user name>/`.

**User:** open `https://DOMAIN`, sign in, and run the command the page shows on the NAS, as that same user (with a normal user: **without sudo**). The code works once, for 10 minutes:

```sh
yyfsd pair https://DOMAIN CODE
```

Start and check:

```sh
sudo systemctl enable --now yyfsd
systemctl is-active yyfsd; ps -o user=,cmd= -C yyfsd        # active, and the user you chose
sudo journalctl -u yyfsd -n 20 --no-pager                   # "connected to the server at wss://…"
```

The web page continues by itself. Ask the user to upload a small file there and look for it under `/srv/yyfs`.

## 6. Apps (optional)

**Linux computer:** install `yyfs` as in step 3. Then, as the normal user:

```sh
yyfs login https://DOMAIN NAME          # user: asks for the password
systemctl --user enable --now yyfs      # the files are in ~/yyfs
yyfs status
```

**Mac:** download `yyfs-VERSION-mac.zip` from the release, unzip it, move `yyfs.app` to Applications and open it. macOS blocks it because it has no Apple developer certificate. The user allows it in System Settings > Privacy & Security, logs in from the menu bar, and turns yyfs on in System Settings > General > Login Items & Extensions. Do not turn off macOS security to get around this.

## If something fails

| What you see | What to do |
| --- | --- |
| `acme: … (retrying in …)` | DNS does not lead here, or TCP 80 is closed. Fix it, then `sudo systemctl restart yyfs-hub`. Do not restart again and again: Let's Encrypt limits attempts. |
| the hub cannot listen on a port | `sudo ss -lntup`: another program uses it |
| `this NAS is not paired yet` | run `yyfsd pair` as in step 5, then `sudo systemctl restart yyfsd` |
| `this code is wrong, used or expired` | load the web page again for a new code |
| yyfsd cannot read or write `/etc/yyfs/nas.ini` or its key | it was paired as another user than yyfsd runs as: `sudo chown -R USER: /var/lib/yyfs` and `sudo chown USER: /etc/yyfs /etc/yyfs/nas.ini` |
| yyfsd fails with `status=217/USER` | the user in `yyfsd.service.d/user.conf` does not exist |
| login fails with the right password | After 10 failed logins, wait a minute, or `sudo systemctl restart yyfs-hub`. With two-step login, compare the clocks (`timedatectl`): codes need the right time. |
| the page works, files do not connect | open UDP 3478 and 49152-49252 and TCP 3478; check `public_ip` |
| password lost | **user:** `sudo yyfs-hub adduser NAME` again, then `sudo systemctl reload yyfs-hub` |
| it asks for a code and the user does not want that, or lost the key | `sudo yyfs-hub twostep NAME off`, then `sudo systemctl reload yyfs-hub`. Accounts made before 0.1.5 have codes on. |

## Update

Install the newer package as in step 3, then `sudo systemctl restart yyfs-hub` or `sudo systemctl restart yyfsd`. The settings stay. For the Linux app: `systemctl --user restart yyfs`.

## Remove

`sudo systemctl disable --now SERVICE`, then `sudo apt-get remove PACKAGE`. Settings and files stay in `/etc/yyfs`, `/var/lib/yyfs`, `/var/lib/yyfs-hub` and `/srv/yyfs`. Never delete `/srv/yyfs` unless the user asks for exactly that: it holds their files.

## At the end, tell the user

What was installed where, the address to open, where the files are on the NAS, which checks passed, and what is still left for them to do.
