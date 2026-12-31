#!/bin/sh
# Makes the .deb packages from build/ and out/ (bun run build:hub) in build/packages/.  packaging/deb.sh VERSION
set -e
cd "$(dirname "$0")/.."
V=$1 A=$(dpkg --print-architecture) O=build/packages
[ -n "$V" ] && [ -f out/index.html ]
mkdir -p $O

# name, what it is, needs, suggests; then its files as FROM:TO
pack() {
    n=$1 what=$2 needs=$3 also=$4; shift 4
    r=build/deb/$n; rm -rf "$r"; mkdir -p "$r/DEBIAN" "$r/usr/share/doc/$n"
    for f in "$@" LICENSE:usr/share/doc/$n/copyright; do
        mkdir -p "$r/$(dirname "${f#*:}")"; cp -r "${f%%:*}" "$r/${f#*:}"
    done
    packaging/notices.sh > "$r/usr/share/doc/$n/third-party-licenses"
    find "$r/usr" -name '*.service' -exec sed -i 's|/usr/local/bin/|/usr/bin/|' {} +
    for b in "$r"/usr/bin/*; do strip "$b"; done
    chmod -R u=rwX,go=rX "$r"
    {
        echo "Package: $n"; echo "Version: $V"; echo "Architecture: $A"; echo "Section: net"; echo "Priority: optional"
        echo "Maintainer: YinYue <yinyue123@users.noreply.github.com>"; echo "Homepage: https://github.com/yinyue123/yyfs"
        echo "Depends: $needs"; [ -z "$also" ] || echo "Recommends: $also"
        echo "Installed-Size: $(du -sk "$r/usr" | cut -f1)"; echo "Description: $what"
    } > "$r/DEBIAN/control"
    dpkg-deb --root-owner-group -Zxz -b "$r" "$O/${n}_${V}_$A.deb" > /dev/null
}
C="libc6 (>= 2.36)"
pack yyfs-hub "yyfs for the public server: web client, login, TURN" "$C" "" build/yyfs-hub:usr/bin/yyfs-hub out:usr/share/yyfs-hub/web \
    deploy/hub.ini:usr/share/doc/yyfs-hub/hub.ini deploy/yyfs-hub.service:usr/lib/systemd/system/yyfs-hub.service
pack yyfsd "yyfs for the NAS: files, photos, movies, terminal" "$C" "ffmpeg, transmission-daemon" build/yyfsd:usr/bin/yyfsd \
    deploy/nas.ini:usr/share/doc/yyfsd/nas.ini deploy/yyfsd.service:usr/lib/systemd/system/yyfsd.service
pack yyfs "The files on your NAS as a folder on this computer" "$C, fuse3, libfuse3-3" "" build/yyfs:usr/bin/yyfs build/yyfs-cli:usr/bin/yyfs-cli \
    deploy/yyfs.service:usr/lib/systemd/user/yyfs.service
ls -l $O
