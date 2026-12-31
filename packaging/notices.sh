#!/bin/sh
# The licenses of the libraries that are linked in.
cd "$(dirname "$0")/../third_party" || exit 1
for l in */LICENSE*; do echo; echo "==== $l"; cat "$l"; done
for l in crypt_blowfish/crypt_blowfish.c picohttpparser/picohttpparser.c; do echo; echo "==== $l"; sed '/\*\//q' "$l"; done
