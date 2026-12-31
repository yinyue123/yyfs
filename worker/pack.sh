#!/bin/sh
# Puts the Worker and the web client (bun run build:hub makes it, in out/) into build/worker, ready for: npx wrangler deploy
set -e
cd "$(dirname "$0")/.."
rm -rf build/worker && mkdir -p build/worker
cp worker/worker.js worker/wrangler.jsonc worker/README.md build/worker/
cp -R out build/worker/web
find build/worker/web -name '*.gz' -o -name '*.br' | xargs -r rm -f
cat > build/worker/web/_headers <<'H'
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: same-origin
  Content-Security-Policy: frame-ancestors 'self'
/_next/static/*
  Cache-Control: public, max-age=31536000, immutable
H
big=$(find build/worker/web -type f -size +25600k)
[ -z "$big" ] || { echo "larger than the 25 MiB Cloudflare allows: $big"; exit 1; }
