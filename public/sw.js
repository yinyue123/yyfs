// Lets <video> play files from the NAS: /nas/file/<path> is answered by the page, piece by piece.
const PIECE = 2 * 1024 * 1024;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin && u.pathname.startsWith("/nas/file/")) e.respondWith(answer(e, u));
});
async function answer(e, u) {
  const page = await self.clients.get(e.clientId);
  if (!page) return new Response("", { status: 503 });
  const path = decodeURIComponent(u.pathname.slice("/nas/file".length));
  const m = /^bytes=(\d+)-(\d*)$/.exec(e.request.headers.get("range") ?? "bytes=0-");
  if (!m) return new Response("", { status: 416 });
  const offset = +m[1], length = Math.min(m[2] ? +m[2] - offset + 1 : PIECE, PIECE);
  const r = await new Promise((done) => {
    const c = new MessageChannel();
    c.port1.onmessage = (x) => done(x.data);
    page.postMessage({ path, offset, length }, [c.port2]);
  });
  if (r.error) return new Response(r.error, { status: 404 });
  if (offset >= r.size) return new Response("", { status: 416, headers: { "content-range": `bytes */${r.size}` } });
  // Only as a movie or sound, never as a page that could run something.
  const type = /^(video|audio)\/[\w.+-]+$/.test(u.searchParams.get("type") ?? "") ? u.searchParams.get("type") : "application/octet-stream";
  return new Response(r.body, { status: 206, headers: { "content-type": type, "accept-ranges": "bytes", "x-content-type-options": "nosniff", "content-length": String(r.body.byteLength), "content-range": `bytes ${offset}-${offset + r.body.byteLength - 1}/${r.size}` } });
}
