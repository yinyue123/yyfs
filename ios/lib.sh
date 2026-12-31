#!/bin/sh
# Called by Xcode before it compiles the app: the C library, and the certificate authorities this Mac trusts.
set -e
cd "$(dirname "$0")/.."
env -i PATH="/usr/bin:/bin:/usr/sbin:/sbin" HOME="$HOME" ${DEVELOPER_DIR:+DEVELOPER_DIR="$DEVELOPER_DIR"} make -k -j"$(sysctl -n hw.ncpu)" IOS="$PLATFORM_NAME" "build/$PLATFORM_NAME/libphone.a"
cp /etc/ssl/cert.pem "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/cacert.pem"
{ cat LICENSE; packaging/notices.sh; } > "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/licenses.txt"
