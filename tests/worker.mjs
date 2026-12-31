// Runs the Cloudflare Worker (worker/) on this machine in Cloudflare's own runtime, with a real NAS and clients.
//   WRANGLER=path/to/wrangler node tests/worker.mjs [build]     needs worker/pack.sh first
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, ".."), bin = path.join(root, process.argv[2] ?? "build"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "yyfs-worker-")), f = (n) => path.join(dir, n);
const PORT = 18787, API = 18788, base = `http://localhost:${PORT}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0; const procs = [];
const check = (n, ok, d = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "ok  " : "FAIL"} ${n}${ok ? "" : "\n     " + (typeof d === "string" ? d : JSON.stringify(d)).slice(0, 1500)}`); };
const soon = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await fn()) return true; return false; };
const start = (cmd, args, o = {}) => { const p = spawn(cmd, args, { ...o, detached: true }); p.log = ""; p.stdout.on("data", (d) => (p.log += d)); p.stderr.on("data", (d) => (p.log += d)); p.on("exit", (c, s) => (p.code = c ?? s)); procs.push(p); return p; };
const run = (name, args, input = "") => new Promise((done) => { const p = spawn(path.join(bin, name), args); let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("exit", (code) => done({ code, out })); p.stdin.end(input); setTimeout(() => p.kill(), 60000).unref(); });
const cli = (args, input, c = "client.ini") => run("yyfs-cli", ["-c", f(c), ...args], input);

async function main() {
  // what Cloudflare's TURN service would answer
  const asked = []; let down = false;
  http.createServer((q, r) => { asked.push([q.url, q.headers.authorization]); if (down) { r.statusCode = 500; return r.end(); } r.statusCode = 201; r.end(JSON.stringify({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] }, { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp", "turn:turn.cloudflare.com:80?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp"], username: "cfname", credential: "cfpass" }] })); }).listen(API).unref();
  fs.cpSync(path.join(root, "build/worker"), f("w"), { recursive: true });
  const dev = () => start(process.env.WRANGLER ?? "wrangler", ["dev", "--port", PORT, "--ip", "127.0.0.1", "--persist-to", f("state"), "--var", "OWNER:anna", "--var", "PASSWORD:a long password", "--var", "TURN_KEY:0123abcd", "--var", "TURN_SECRET:k1secret", "--var", `TURN_API:http://127.0.0.1:${API}`], { cwd: f("w"), env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  let w = dev();
  check("starts", await soon(() => fetch(base).then((r) => r.ok, () => false), 60000), w.log);
  const page = await fetch(base), news = await fetch(base + "/news");
  check("serves the web client", /<!doctype html/i.test(await page.text()) && news.ok && page.headers.get("content-security-policy") === "frame-ancestors 'self'", [...page.headers]);
  const api = (p, m = "GET", b, h = {}) => fetch(base + p, { method: m, body: b && JSON.stringify(b), headers: { "content-type": "application/json", ...h }, redirect: "manual" });
  check("the API needs a login", (await api("/api/v1/me")).status === 401 && (await api("/ws/client")).status === 401 && (await api("/ws/nas")).status === 401);
  check("refuses a login from another site", (await api("/api/v1/login", "POST", { user: "anna", password: "a long password" }, { origin: "https://evil.example" })).status === 403);
  const no = await Promise.all([["anna", "wrong one"], ["nobody", "a long password"]].map(async ([user, password]) => { const r = await api("/api/v1/login", "POST", { user, password }); return r.status + await r.text(); }));
  check("refuses wrong logins, and does not say what was wrong", no[0].startsWith("401") && no[0] === no[1], no);
  let r = await cli(["login", base, "anna"], "a long password\n"); check("yyfs-cli logs in", r.code === 0, r.out);
  const cookie = /session = (\S+)/.exec(fs.readFileSync(f("client.ini"), "utf8"))?.[1], me = { cookie };

  // --- the NAS
  fs.mkdirSync(f("files/Documents"), { recursive: true }); fs.writeFileSync(f("files/Documents/a.txt"), "hello");
  fs.writeFileSync(f("nas.ini"), `[nas]\nstate_dir = ${f("nas")}\n[files]\nroot = ${f("files")}\n`, { mode: 0o600 });
  const code = /pair \S+ (\S+)/.exec((await cli(["code", "home"])).out)?.[1], nasRun = (...a) => run("yyfsd", ["-c", f("nas.ini"), ...a]);
  check("refuses a wrong pairing code", (await nasRun("pair", base, "AAAA-AAAA")).code !== 0);
  r = await nasRun("pair", base, code ?? ""); check("a NAS pairs with a code", r.code === 0, r.out);
  check("which works only once", (await nasRun("pair", base, code ?? "")).code !== 0);
  const nasUp = () => start(path.join(bin, "yyfsd"), ["-c", f("nas.ini"), "-v"]);
  let nas = nasUp();
  const state = async () => (await (await api("/api/v1/enroll/codes/" + code, "GET", null, me)).json());
  check("the NAS connects", await soon(async () => (await state()).online), nas.log.slice(-900));
  r = await cli(["test", "home", "--bytes", "20000000"]); check("a client reaches it, directly", r.code === 0 && /direct/.test(r.out), r.out + nas.log.slice(-900));

  // --- the protocol, as a client sees it
  const open = async (h = me) => { const ws = new WebSocket(base.replace("http", "ws") + "/ws/client", { headers: h }), got = []; ws.onmessage = (e) => got.push(JSON.parse(e.data)); ws.onclose = () => (ws.gone = true); ws.onerror = () => {}; await soon(() => got.length || ws.gone, 5000); return { ws, got, send: (t, d, sid, id) => ws.send(JSON.stringify({ t, d, sid, id })), want: async (t, n = 1) => { await soon(() => got.filter((m) => m.t === t).length >= n, 6000); return got.filter((m) => m.t === t)[n - 1]; } }; };
  const c = await open(); check("lists the NAS", c.got[0]?.t === "devices" && c.got[0].d.devices[0]?.id === "home" && c.got[0].d.devices[0].online && c.got[0].d.devices[0].owner && c.got[0].d.devices[0].fingerprint, c.got);
  c.send("session.request", { device: "home" }, undefined, 5);
  const ack = await c.want("ack"), ice = await c.want("session.ice"), offer = await c.want("signal");
  check("gives out Cloudflare's STUN and TURN", ice?.d.ice_servers.map((s) => s.urls[0]).join(" ") === "stun:stun.cloudflare.com:3478 turn:turn.cloudflare.com:3478?transport=udp turn:turn.cloudflare.com:80?transport=tcp turns:turn.cloudflare.com:443?transport=tcp" && ice.d.ice_servers[1].credential === "cfpass" && !ice.d.ice_servers[0].username && ice.d.choices.length === 3, ice);
  check("asks Cloudflare once, with the key", asked.length === 1 && asked[0][0] === "/v1/turn/keys/0123abcd/credentials/generate-ice-servers" && asked[0][1] === "Bearer k1secret", asked);
  check("passes the offer of the NAS on", ack?.id === 5 && offer?.sid === ack.d.sid && offer.d.type === "offer", offer);
  c.send("session.turn", { turn: ["turns:turn.cloudflare.com:443?transport=tcp"], relay_only: true }, ack.d.sid); const ice2 = await c.want("session.ice", 2);
  check("changes the servers of a session", ice2?.d.relay_only === true && ice2.d.ice_servers.length === 2, ice2);
  c.ws.close(); await sleep(500);
  const c2 = await open(); c2.send("session.resume", {}, ack.d.sid, 9); check("a session goes on after the connection broke", !!(await c2.want("session.ice")), c2.got);
  c2.send("session.resume", {}, "s_nothing", 10); check("an unknown one does not", (await c2.want("session.unknown"))?.id === 10);
  c2.send("signal", { type: "x" }, "s_nothing", 11); check("nobody gets into another session", (await c2.want("error"))?.d.code === "not_found");

  // --- family
  r = await (await api("/api/v1/nas/home/members", "POST", { user: "mom" }, me)).json();
  check("invites someone", /^[0-9a-f]{32}$/.test(r.code ?? ""), r);
  check("the link says for whom", (await (await api("/api/v1/join", "POST", { code: r.code })).json()).user === "mom");
  check("asks for 6 characters", (await api("/api/v1/join", "POST", { code: r.code, password: "short" })).status === 400);
  const j = await api("/api/v1/join", "POST", { code: r.code, password: "moms password" }), mom = { cookie: j.headers.get("set-cookie")?.split(";")[0] };
  check("they join, and are logged in", j.ok && (await (await api("/api/v1/me", "GET", null, mom)).json()).user === "mom");
  check("the link works once", (await api("/api/v1/join", "POST", { code: r.code, password: "another one" })).status === 404);
  const m1 = await open(mom), dv = m1.got[0]?.d.devices[0]; check("they see the NAS, but not who else does", dv?.id === "home" && !dv.owner && !("members" in dv), dv);
  check("and cannot manage it", (await api("/api/v1/nas/home/members", "POST", { user: "eve" }, mom)).status === 404 && (await api("/api/v1/nas/home", "DELETE", null, mom)).status === 404);
  check("they log in with their password only", (await api("/api/v1/login", "POST", { user: "mom", password: "moms password" })).ok && (await api("/api/v1/login", "POST", { user: "mom", password: "a long password" })).status === 401);
  await api("/api/v1/nas/home/members/mom", "DELETE", null, me); m1.send("session.request", { device: "home" }, undefined, 3);
  check("after they were removed they reach nothing", (await m1.want("error"))?.d.code === "not_found" && (await m1.want("devices", 2))?.d.devices.length === 0, m1.got);

  // --- own TURN servers
  check("keeps the user's own TURN servers, without showing passwords", (await cli(["turn", "add", "turn:turn.example.com:3478?transport=udp", "me"], "secret word\n")).code === 0 && /turn\.example\.com.*me/.test((r = (await cli(["turn"])).out)) && !/secret word/.test(r), r);

  // --- a restart
  process.kill(-w.pid, "SIGKILL"); await sleep(1500); w = dev();
  check("starts again", await soon(() => fetch(base).then((x) => x.ok, () => false), 60000), w.log);
  check("logins stay", (await (await api("/api/v1/me", "GET", null, me)).json()).user === "anna");
  check("the NAS comes back by itself", await soon(async () => { const x = await open(), on = x.got[0]?.d.devices[0]?.online; x.ws.close(); return on; }, 40000), nas.log.slice(-900));
  r = await cli(["test", "home", "--bytes", "1000"]); check("and can be reached", r.code === 0, r.out);
  nas.kill("SIGTERM"); const c3 = await open();
  check("shows when the NAS is off", await soon(() => c3.got.some((m) => m.t === "device" && !m.d.online) || c3.got[0]?.d.devices[0].online === false), c3.got);
  c3.send("session.request", { device: "home" }, undefined, 4); check("and says so", (await c3.want("error"))?.d.code === "offline", c3.got);

  // --- with the page itself
  nas = nasUp(); await soon(async () => { const x = await open(), on = x.got[0]?.d.devices[0]?.online; x.ws.close(); return on; });
  const { default: puppeteer } = await import("puppeteer").catch(() => import("puppeteer-core").catch(() => ({})));
  const exe = process.env.CHROME ?? ["google-chrome", "chromium", "chrome"].map((n) => spawnSync("which", [n], { encoding: "utf8" }).stdout.trim()).find(Boolean);
  if (puppeteer && (exe || puppeteer.executablePath)) {
    const b = await puppeteer.launch({ ...(exe ? { executablePath: exe } : {}), args: ["--no-sandbox"] }), p = await b.newPage();
    await p.setViewport({ width: 1300, height: 850 }); await p.goto(base); await p.waitForSelector(".signin input.field", { timeout: 20000 });
    const i = await p.$$(".signin input.field"); await i[0].type("anna"); await i[1].type("a long password"); await p.keyboard.press("Enter");
    check("the web desktop opens, and reaches the NAS", await p.waitForSelector('[aria-label="Connected: Direct"]', { timeout: 30000 }).then(() => true, () => false), w.log.slice(-1200));
    await b.close();
  } else console.log("skip the page: no Chrome");

  // --- guessing, last, as it locks this address
  let last; for (let k = 0; k < 11; k++) last = await api("/api/v1/login", "POST", { user: "anna", password: "guess " + k });
  check("locks an address after many wrong passwords", last.status === 429 && (await api("/api/v1/login", "POST", { user: "anna", password: "a long password" })).status === 429);
  await api("/api/v1/logout", "POST", {}, me); check("logging out ends the login", (await api("/api/v1/me", "GET", null, me)).status === 401);
  check("no errors in the Worker", !/Uncaught|\[ERROR\]|TypeError/.test(w.log), w.log.slice(-2500));
}
try { await main(); } catch (e) { failed++; console.log("FAIL", e.stack); for (const p of procs) console.log("---\n" + p.log.slice(-1500)); }
for (const p of procs) if (p.code === undefined) try { process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ }
fs.rmSync(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
