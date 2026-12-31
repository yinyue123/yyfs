# yyfs on Cloudflare, without a server

This Worker replaces `yyfs-hub`: login, pairing, family accounts, the web client, and it introduces your devices to the NAS. The NAS, the apps and the web client are the same as with a server. Files go directly between a device and the NAS, or, when no direct path is found, encrypted through Cloudflare's TURN. It fits Cloudflare's free plan.

You need a Cloudflare account and [Node.js](https://nodejs.org) 22 or later on any computer.

1. Get `yyfs-worker-….zip` from Releases and unpack it. From the source: `bun install && bun run build:hub && worker/pack.sh`, then use `build/worker`.
2. In that folder, set your user name at `OWNER` in `wrangler.jsonc`. If your domain is on Cloudflare, also turn on `routes` with your address: `workers.dev` addresses are blocked in some countries.
3. Deploy, and choose a password:

   ```sh
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put PASSWORD
   ```

   Use a long password: this address is on the internet. `deploy` prints the address.
4. For TURN, which connects devices when a direct path is not possible: make a key at dash.cloudflare.com > Realtime > TURN Server, then

   ```sh
   npx wrangler secret put TURN_KEY       # the key's ID
   npx wrangler secret put TURN_SECRET
   ```

   1,000 GB a month are free, then it costs $0.05 per GB (as of December 2026). Without a key there is only STUN, which is free, and some networks will not connect.
5. Open the address, log in, make a pairing code, and on the NAS run `sudo yyfsd pair https://ADDRESS CODE` and `sudo systemctl restart yyfsd`. A NAS belongs to one server at a time.

Optional: `npx wrangler secret put TOTP` with a base32 key turns on codes from an authenticator app for the owner.

**Update:** unpack the new zip, set `OWNER` and `routes` again, `npx wrangler deploy`. Passwords, accounts and the NAS stay.

Test it on your own computer: `node tests/worker.mjs` with `WRANGLER` set to wrangler's path.
