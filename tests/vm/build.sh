#!/bin/sh
# Makes build/vm/ (kernel and initrd) for tests/mac.mjs. Runs on Linux; needs gcc-aarch64-linux-gnu, cpio, xz, kmod.
set -e
cd "$(dirname "$0")/../.."
B=build/arm64 O=build/vm D=https://deb.debian.org/debian
I=$D/dists/trixie/main/installer-arm64/current/images
make -j"$(nproc)" CC=aarch64-linux-gnu-gcc B=$B LDFLAGS="-static -s -Wl,--gc-sections" $B/yyfs-hub $B/yyfsd > /dev/null
rm -rf $O; mkdir -p $O/di $O/root/mods $O/bb
get() { curl -sSfL --retry 3 -o "$2" "$1"; }
get $I/SHA256SUMS $O/sums
for f in linux initrd.gz; do
    get $I/netboot/debian-installer/arm64/$f $O/$f
    echo "$(grep " ./netboot/debian-installer/arm64/$f\$" $O/sums | cut -c1-64)  $O/$f" | sha256sum -c -
done
(cd $O/di && zcat ../initrd.gz | cpio -id --quiet 'usr/lib/modules/*')
get $D/dists/trixie/main/binary-arm64/Packages.xz $O/p.xz
set -- $(xz -dc $O/p.xz | awk '/^Package: /{p=$2} p=="busybox-static" && /^(Filename|SHA256): /{print $2}')
get $D/$1 $O/bb.deb; echo "$2  $O/bb.deb" | sha256sum -c -
dpkg-deb -x $O/bb.deb $O/bb
M=$(ls -d $O/di/usr/lib/modules/*); K=$(basename "$M"); depmod -b $O/di/usr "$K"
modprobe -d $O/di/usr -S "$K" --show-depends virtio_net | awk '$1=="insmod"{print $2}' | while read -r m; do
    xz -dc "$m" > "$O/root/mods/$(basename "$m" .xz)"; basename "$m" .xz >> $O/root/mods/order
done
cp $O/bb/usr/bin/busybox $O/root/busybox; cp tests/vm/init $B/yyfs-hub $B/yyfsd $O/root/; mv $O/root/init $O/root/yyinit; chmod +x $O/root/yyinit
[ ! -f out/index.html ] || { cp -r out $O/root/web; rm -rf $O/root/web/samples; [ -n "$OFFICE" ] || find $O/root/web -name "*.wasm" -delete; } # the web desktop; the office apps are large
(cd $O/root && find . | cpio -o -H newc --quiet | gzip -1) > $O/nas.gz
rm -rf $O/di $O/root $O/bb $O/bb.deb $O/p.xz $O/sums $O/initrd.gz
ls -l $O
