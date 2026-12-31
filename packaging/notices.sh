#!/bin/sh
# The licenses of the libraries that are linked in.
cd "$(dirname "$0")/../third_party" || exit 1
for l in */LICENSE*; do echo; echo "==== $l"; cat "$l"; done
for l in crypt_blowfish/crypt_blowfish.c picohttpparser/picohttpparser.c; do echo; echo "==== $l"; sed '/\*\//q' "$l"; done
echo; echo "==== libfuse, linked into yyfs for Linux: LGPL-2.1, https://github.com/libfuse/libfuse"
cat /usr/share/common-licenses/LGPL-2.1 2>/dev/null || true
