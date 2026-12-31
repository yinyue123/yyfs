// End-to-end tests: a hub, a NAS and clients on this machine.  node tests/backend.mjs [build-dir]
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import dgram from "node:dgram";
import net from "node:net";

const bin = path.resolve(process.argv[2] ?? "build");
const dir = mkdtempSync(path.join(tmpdir(), "yyfs-test-"));
const f = (n) => path.join(dir, n);
const HTTP = 18080, TLS = 18443, TURN = 13478, CF = 18099;
const procs = [];
let failed = 0, passed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, ok, detail = "") {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : "\n     " + String(detail).trim().replace(/\n/g, "\n     ")}`);
}
function start(name, args) {
  const p = spawn(path.join(bin, name), args, { stdio: ["ignore", "pipe", "pipe"] });
  p.log = "";
  p.stdout.on("data", (d) => (p.log += d));
  p.stderr.on("data", (d) => (p.log += d));
  p.on("exit", (code, sig) => { p.code = code ?? sig; });
  procs.push(p);
  return p;
}
async function until(what, fn, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await fn()) return;
  throw new Error("timed out waiting for " + what);
}
const run = (name, args, input = "") => {
  const r = spawnSync(path.join(bin, name), args, { input, encoding: "utf8", timeout: 130000 });
  return { code: r.status, out: r.stdout + r.stderr };
};
const cli = (args, input) => run("yyfs-cli", ["-c", f("client.ini"), ...args], input);

function totp(secret, at = Date.now()) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

// Runs in the page: what the web client will do.
async function page({ turn, relay, then }) {
  const out = { bytes: 0, offers: 0, log: [] };
  const ws = new WebSocket(location.origin.replace("http", "ws") + "/ws/client");
  const send = (t, d, sid, id) => ws.send(JSON.stringify({ t, id, sid, d }));
  const choice = (t) => ({ ...(t ? { turn: t } : {}), relay_only: relay });
  let pc, sid, ctrl, t0, chain = Promise.resolve();
  return await new Promise((done) => {
    const end = (why) => { out.why = why; pc?.close(); ws.close(); done(out); };
    setTimeout(() => end("timeout"), 40000);
    const config = (d) => ({ iceServers: d.ice_servers, iceTransportPolicy: d.relay_only ? "relay" : "all" });
    const onBulk = (e) => {
      t0 ??= performance.now();
      out.bytes += e.data.byteLength;
      if (then && out.bytes > 5e6) { send("session.turn", choice([then]), sid); then = null; }
      if (out.bytes >= 20e6) {
        out.mbit = Math.round((out.bytes * 8) / 1e3 / (performance.now() - t0));
        out.received = true;
        ctrl.send(JSON.stringify({ t: "info", id: 3, d: {} }));
      }
    };
    const onCtrl = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "hello") {
        const bulk = pc.createDataChannel("bulk");
        bulk.binaryType = "arraybuffer";
        bulk.onmessage = onBulk;
        bulk.onopen = () => ctrl.send(JSON.stringify({ t: "speed", id: 2, d: { bytes: 20e6 } }));
      } else if (m.t === "error") end("NAS: " + e.data);
      else if (m.t === "ack" && m.id === 3) {
        // the new path may still be coming up when the last byte arrives
        const settled = !out.switching || m.d.relay.includes("tcp") || (out.polls = (out.polls ?? 0) + 1) > 40;
        out.path = m.d.path;
        if (settled) end("ok");
        else setTimeout(() => ctrl.send(JSON.stringify({ t: "info", id: 3, d: {} })), 250);
      }
    };
    const handle = async (m) => {
      if (m.t === "devices" && !sid) send("session.request", { device: "home", ...choice(turn) }, undefined, 1);
      else if (m.t === "ack") sid = m.d.sid;
      else if (m.t === "error" || m.t === "session.end") end(JSON.stringify(m));
      else if (m.t === "session.ice") {
        if (pc) { out.switching = true; return pc.setConfiguration(config(m.d)); }
        pc = new RTCPeerConnection(config(m.d));
        pc.onicecandidate = (e) => e.candidate && send("signal", { type: "candidate", ...e.candidate.toJSON() }, sid);
        pc.onconnectionstatechange = () => out.log.push(pc.connectionState);
        pc.ondatachannel = (e) => { if (e.channel.label === "ctrl") { ctrl = e.channel; ctrl.onmessage = onCtrl; } };
      } else if (m.t === "signal" && m.d.type === "offer") {
        out.offers++;
        await pc.setRemoteDescription(m.d);
        await pc.setLocalDescription();
        send("signal", { type: "answer", sdp: pc.localDescription.sdp }, sid);
      } else if (m.t === "signal" && m.d.type === "candidate") {
        await pc.addIceCandidate({ candidate: m.d.candidate, sdpMid: m.d.sdpMid, sdpMLineIndex: m.d.sdpMLineIndex, usernameFragment: m.d.usernameFragment })
          .catch((e) => out.log.push(String(e)));
      }
    };
    ws.onmessage = (e) => { chain = chain.then(() => handle(JSON.parse(e.data))).catch((x) => end(String(x))); };
    ws.onclose = () => end("hub connection closed");
  });
}

async function chrome(base, cookie, opts) {
  const prof = f("chrome" + Math.random());
  const p = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--ignore-certificate-errors", "--remote-debugging-port=0", `--user-data-dir=${prof}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    await until("Chrome", () => /DevTools listening on (\S+)/.test(err), 20000);
    const port = new URL(/DevTools listening on (\S+)/.exec(err)[1]).port;
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let n = 0;
    const wait = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); };
    const cmd = (method, params) => new Promise((res) => { wait.set(++n, res); ws.send(JSON.stringify({ id: n, method, params })); });
    const [name, value] = cookie.split("=");
    await cmd("Network.setCookie", { name, value, url: base, secure: true, httpOnly: true });
    await cmd("Page.navigate", { url: base + "/" });
    await sleep(700);
    const r = await cmd("Runtime.evaluate", { expression: `(${page})(${JSON.stringify(opts)})`, awaitPromise: true, returnByValue: true });
    ws.close();
    return r.result?.result?.value ?? { error: r };
  } finally {
    p.kill("SIGTERM");
    await until("Chrome to close", () => p.exitCode !== null || p.signalCode !== null, 10000).catch(() => p.kill("SIGKILL"));
  }
}

async function main() {
  // a CA and a certificate for localhost
  const ssl = (...a) => execFileSync("openssl", a, { stdio: "ignore" });
  ssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=test CA", "-keyout", f("ca.key"), "-out", f("ca.pem"));
  ssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=localhost", "-keyout", f("srv.key"), "-out", f("srv.csr"));
  writeFileSync(f("ext"), "subjectAltName=DNS:localhost\n");
  ssl("x509", "-req", "-in", f("srv.csr"), "-CA", f("ca.pem"), "-CAkey", f("ca.key"), "-CAcreateserial", "-days", "2", "-extfile", f("ext"), "-out", f("srv.pem"));
  mkdirSync(f("web/_next/static"), { recursive: true });
  writeFileSync(f("web/index.html"), "<!doctype html>home");
  writeFileSync(f("web/news.html"), "<!doctype html>news");

  writeFileSync(f("hub.ini"), `[server]
host = localhost
state_dir = ${f("hub")}
[http]
listen = 127.0.0.1:${HTTP}
web_root = ${f("web")}
[tls]
listen = 127.0.0.1:${TLS}
cert = ${f("srv.pem")}
key = ${f("srv.key")}
[auth]
max_failed_logins = 6
lockout_seconds = 2
[turn]
listen = 0.0.0.0:${TURN}
public_ip = 127.0.0.1
allow_private_peers = yes
`, { mode: 0o600 });

  const add = run("yyfs-hub", ["-c", f("hub.ini"), "adduser", "anna"], "a long password\n");
  check("adduser needs only a password", add.code === 0 && !/otpauth/.test(add.out) && !/\[totp\]/.test(readFileSync(f("hub.ini"), "utf8")), add.out);
  const two = run("yyfs-hub", ["-c", f("hub.ini"), "twostep", "anna", "on"]), secret = /^ {2}([A-Z2-7]{32})$/m.exec(two.out)?.[1];
  check("twostep makes an authenticator key", two.code === 0 && secret, two.out);
  check("twostep refuses unknown users", run("yyfs-hub", ["-c", f("hub.ini"), "twostep", "eve", "on"]).code !== 0);
  check("adduser refuses a short password", run("yyfs-hub", ["-c", f("hub.ini"), "adduser", "bob"], "short\n").code !== 0);
  run("yyfs-hub", ["-c", f("hub.ini"), "adduser", "carl"], "another password\n");
  run("yyfs-hub", ["-c", f("hub.ini"), "twostep", "carl", "on"]); run("yyfs-hub", ["-c", f("hub.ini"), "twostep", "carl", "off"]);

  const hub = start("yyfs-hub", ["-c", f("hub.ini"), "-v"]);
  await until("the hub", () => /yyfs-hub .*NAS/.test(hub.log));

  // --- web and login
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const base = `https://localhost:${TLS}`;
  const get = (p, o) => fetch(base + p, { redirect: "manual", ...o });
  check("serves the web client", (await (await get("/")).text()).includes("home") && (await (await get("/news")).text()).includes("news"));
  check("plain HTTP goes to HTTPS", (await fetch(`http://localhost:${HTTP}/`, { redirect: "manual" })).status === 308);
  check("refuses paths outside the web folder", (await get("/%2e%2e/hub.ini")).status >= 400 && (await get("/..%2fhub.ini")).status >= 400);
  check("the API needs a login", (await get("/api/v1/me")).status === 401);
  const login = (b, h = {}) => get("/api/v1/login", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", ...h } });
  const bad1 = await login({ user: "anna", password: "a long password", code: "000000" });
  const bad2 = await login({ user: "anna", password: "wrong password", code: totp(secret) });
  const bad3 = await login({ user: "nobody", password: "wrong password", code: "123456" });
  const msgs = await Promise.all([bad1, bad2, bad3].map((r) => r.text()));
  check("needs both password and code, and does not say which was wrong", [bad1, bad2, bad3].every((r) => r.status === 401) && new Set(msgs).size === 1, msgs);
  const ask = await login({ user: "anna", password: "a long password" }), blind = await login({ user: "anna", password: "wrong password" });
  check("asks for the code only after the right password", ask.status === 401 && (await ask.json()).error === "code_needed" && !ask.headers.get("set-cookie") && blind.status === 401 && (await blind.json()).error === "unauthorized");
  check("refuses a login from another site", (await login({ user: "anna", password: "a long password", code: totp(secret) }, { origin: "https://evil.example" })).status === 403);
  const good = cli(["login", base, "anna", f("ca.pem")], `a long password\n${totp(secret)}\n`);
  check("logs in with password and code", good.code === 0, good.out);
  check("a code works only once", (await login({ user: "anna", password: "a long password", code: totp(secret) })).status === 401);
  check("the client's settings are private", (statSync(f("client.ini")).mode & 0o077) === 0);

  // --- pairing
  const code = /pair \S+ (\S+)/.exec(cli(["code", "home"]).out)?.[1];
  writeFileSync(f("nas.ini"), `[nas]\nstate_dir = ${f("nas")}\n[hub]\nca_file = ${f("ca.pem")}\n[files]\nroot = ${f("files")}\n`, { mode: 0o600 });
  const nasRun = (...a) => run("yyfsd", ["-c", f("nas.ini"), ...a]);
  check("refuses a wrong pairing code", nasRun("pair", base, "AAAA-AAAA").code !== 0);
  const pair = nasRun("pair", base, code ?? "");
  check("pairs with a code", pair.code === 0, pair.out);
  check("a pairing code works only once", nasRun("pair", base, code ?? "").code !== 0);
  let nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]);
  const online = () => until("the NAS", () => (hub.log.match(/NAS home online/g) ?? []).length > (online.n ?? 0)).then(() => { online.n = (hub.log.match(/NAS home online/g) ?? []).length; });
  await online();
  check("another user cannot see or reach the NAS", await (async () => {
    const args = ["-c", f("carl.ini")];
    const r = run("yyfs-cli", [...args, "login", base, "carl", f("ca.pem")], "another password\n");
    return r.code === 0 && /no NAS with that name/.test(run("yyfs-cli", [...args, "test", "home"]).out);
  })());

  // --- every kind of path
  const U = `turn:localhost:${TURN}?transport=udp`, T = `turn:localhost:${TURN}?transport=tcp`, S = `turns:localhost:${TLS}?transport=tcp`;
  let r = cli(["test", "home"]);
  check("connects directly", r.code === 0 && /^path direct/m.test(r.out) && /over direct/.test(r.out), r.out);
  console.log("     " + /speed.*/.exec(r.out)?.[0]);
  for (const [name, url] of [["udp", U], ["tcp", T], ["tls", S]]) {
    r = cli(["test", "home", "--relay", "--turn", url]);
    check(`connects over TURN/${name.toUpperCase()}`, r.code === 0 && r.out.includes(`over relay/${name}`), r.out);
    console.log("     " + /speed.*/.exec(r.out)?.[0]);
  }
  for (const [from, to, name] of [[U, S, "UDP to TLS"], [S, T, "TLS to TCP"]]) {
    r = cli(["test", "home", "--relay", "--turn", from, "--then", to, "--bytes", "60000000"]);
    const paths = [...r.out.matchAll(/^path (\S+)/gm)].map((m) => m[1]);
    check(`switches from ${name} in the middle of a transfer`, r.code === 0 && new Set(paths).size === 2 && !/interrupted/.test(r.out), r.out);
  }
  r = cli(["test", "home", "--then", "turn:localhost:1?transport=tcp", "--bytes", "150000000"]);
  check("a TURN server that does not work leaves the connection alone", r.code === 0 && /over direct/.test(r.out), r.out);
  check("several clients at once", (await Promise.all(Array.from({ length: 6 }, () => new Promise((res) => {
    const p = spawn(path.join(bin, "yyfs-cli"), ["-c", f("client.ini"), "test", "home", "--bytes", "5000000"], { stdio: "ignore" });
    p.on("exit", res);
  })))).every((c) => c === 0));

  // --- a real browser
  const session = /session = (\S+)/.exec(readFileSync(f("client.ini"), "utf8"))[1];
  if (spawnSync("google-chrome", ["--version"]).status === 0) {
    r = await chrome(base, session, { turn: null, relay: false });
    check("Chrome connects directly", r.bytes === 20000000 && r.path === "direct", JSON.stringify(r));
    console.log(`     speed ${r.mbit} Mbit/s`);
    for (const [name, url] of [["UDP", U], ["TCP", T]]) {
      r = await chrome(base, session, { turn: [url], relay: true });
      check(`Chrome connects over TURN/${name}`, r.bytes === 20000000 && r.path === `relay/${name.toLowerCase()}`, JSON.stringify(r));
    }
    r = await chrome(base, session, { turn: [U], relay: true, then: T });
    check("Chrome changes TURN server in the middle of a transfer", r.bytes === 20000000 && r.offers === 2 && r.path === "relay/tcp", JSON.stringify(r));
  } else console.log("skip Chrome: not installed");

  // --- the user's own TURN list
  cli(["turn", "add", "turn:turn.example.com:3478?transport=udp", "me"], "secret word\n");
  const list = cli(["turn"]);
  check("keeps the user's own TURN servers, without showing passwords", /turn\.example\.com.*me/.test(list.out) && !/secret word/.test(list.out), list.out);
  check("refuses a bad TURN address", cli(["turn", "add", "http://x", "me"], "x\n").code !== 0);

  // --- Cloudflare's servers
  // what Cloudflare would answer; first an error, as when it is down
  const asked = [], cf = (await import("node:http")).createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
    asked.push([q.method, q.url, q.headers.authorization, b]);
    if (asked.length === 1) { r.statusCode = 500; return r.end("{}"); }
    r.statusCode = 201; r.end(JSON.stringify({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] }, { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp", "turn:turn.cloudflare.com:3478?transport=tcp", "turn:turn.cloudflare.com:80?transport=tcp", "turns:turn.cloudflare.com:5349?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp"], username: "cfname", credential: "cfpass" }] })); }); }).listen(CF, "127.0.0.1");
  await until("the stand-in for Cloudflare", () => cf.listening);
  const ini = () => readFileSync(f("hub.ini"), "utf8"), CFSET = `cloudflare_key = 0123abcd\ncloudflare_secret = k1secret\ncloudflare_url = http://127.0.0.1:${CF}\n`;
  const servers = async () => { // as a client gets them
    const ws = new WebSocket(base.replace("http", "ws") + "/ws/client", { headers: { cookie: session } });
    try { return await new Promise((ok, no) => { setTimeout(() => no(new Error("no answer")), 8000); ws.onerror = () => no(new Error("refused")); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === "devices") ws.send(JSON.stringify({ t: "session.request", id: 1, d: { device: "home" } })); if (m.t === "session.ice") ok(m.d.ice_servers); }; }); } finally { ws.close(); }
  };
  writeFileSync(f("hub.ini"), ini().replace("[turn]\n", "[turn]\n" + CFSET)); hub.kill("SIGHUP");
  await until("Cloudflare's servers", () => /cloudflare: STUN and TURN are ready/.test(hub.log), 15000);
  check("asks Cloudflare for passwords, again after an error", asked.length === 2 && /HTTP 500/.test(hub.log) && asked.every((q) => q[0] === "POST" && q[1] === "/v1/turn/keys/0123abcd/credentials/generate-ice-servers" && q[2] === "Bearer k1secret" && JSON.parse(q[3]).ttl === 129600), JSON.stringify(asked));
  let got = await servers(); const cfs = got.filter((x) => /cloudflare/.test(x.urls[0]));
  check("gives clients its STUN and one TURN each over UDP, TCP and TLS, beside its own", cfs.map((x) => x.urls[0]).join(" ") === "stun:stun.cloudflare.com:3478 turn:turn.cloudflare.com:3478?transport=udp turn:turn.cloudflare.com:80?transport=tcp turns:turn.cloudflare.com:443?transport=tcp" && !cfs[0].username && cfs.slice(1).every((x) => x.username === "cfname" && x.credential === "cfpass") && got.some((x) => x.urls[0] === U), JSON.stringify(got));
  check("the secret is neither sent nor logged", !/k1secret/.test(JSON.stringify(got) + hub.log));
  writeFileSync(f("hub.ini"), ini().replace(CFSET, "")); hub.kill("SIGHUP"); await sleep(500);
  got = await servers(); check("and they go when they are taken out of the settings", !/cloudflare/.test(JSON.stringify(got)) && got.length > 0, JSON.stringify(got));
  cf.close();

  // --- the NAS's identity
  nas.kill("SIGTERM");
  await until("the NAS to stop", () => nas.code !== undefined);
  check("the NAS stops cleanly", nas.code === 0, nas.log.slice(-1500));
  nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]);
  await online();
  r = cli(["test", "home", "--bytes", "1000"]);
  check("the NAS keeps its key across restarts", r.code === 0, r.out);
  nas.kill("SIGTERM");
  await until("the NAS to stop", () => nas.code !== undefined);
  rmSync(f("nas/identity.pem"));
  nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]);
  await online();
  r = cli(["test", "home", "--bytes", "1000"]);
  check("a client refuses a NAS with a different key", r.code !== 0 && /key mismatch/.test(r.out), r.out);

  // --- things a stranger may send
  const s = dgram.createSocket("udp4");
  for (let i = 0; i < 3000; i++) {
    const b = Buffer.from(Array.from({ length: Math.floor(Math.random() * 200) }, () => Math.floor(Math.random() * 256)));
    if (i % 2 && b.length > 20) { b[0] = 0; b[1] = [1, 3, 4, 6, 8, 9][i % 6]; b.writeUInt16BE((b.length - 20) & ~3, 2); b.writeUInt32BE(0x2112a442, 4); }
    s.send(b, TURN, "127.0.0.1");
  }
  await sleep(300);
  s.close();
  check("the hub survives random packets", (await get("/")).status === 200 && hub.code === undefined, hub.log.slice(-1500));

  // --- what the iPhone app uses
  if (existsSync(path.join(bin, "phone"))) {
    const files = path.join(f("files"), "anna"), jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(30000)]), photo = randomBytes(3_300_000), at = 1.7e12 + 123;
    const phone = async (...a) => { await sleep(20); /* reads the logs of the others meanwhile */ const r = spawnSync(path.join(bin, "phone"), [dir, ...a.map(String)], { maxBuffer: 1e8, timeout: 40000 }); return { out: r.stdout, text: r.stdout.toString("latin1").trim(), err: r.stderr.toString().trim().split("\n").pop() }; };
    writeFileSync(f("a.heic"), photo); writeFileSync(f("a.jpg"), jpg); writeFileSync(f("empty"), "");
    mkdirSync(path.join(files, "Photos/2026"), { recursive: true });
    const P = "/Photos/2026/IMG 1.HEIC", sent = (await phone("send", P, f("a.heic"), at, 0, "")), [ok, digest, where] = [sent.text.split(" ")[0], sent.text.split(" ")[1], path.join(files, P)];
    check("a photo from the phone arrives, with its date", ok === "0" && readFileSync(where).equals(photo) && Math.abs(statSync(where).mtimeMs - at) < 1, sent.text + sent.err);
    check("the same photo is not sent twice", (await phone("send", P, f("a.heic"), at, at, digest)).text.startsWith("1 ") && (await phone("send", P, f("a.heic"), at, 0, "")).text.split(" ").pop() < 5000);
    check("another photo with that name does not replace it", ((await phone("send", P, f("a.jpg"), at + 5000, 0, "")), readFileSync(where).equals(photo)));
    check("a preview made by the phone is used", (await phone("preview", P, f("a.jpg"), at, 400)).text === "0" && (await phone("read", P, "", 400, 0, -1)).out.equals(jpg));
    check("only of that version, and only a JPEG", (await phone("preview", P, f("a.jpg"), at + 1, 400)).text === "-2" && (await phone("preview", P, f("a.heic"), at, 400)).text === "-2" && (await phone("read", P, "", 400, 0, -1)).out.equals(jpg));
    check("reads from the middle", (await phone("read", P, "", 0, 1e6, 5000)).out.equals(photo.subarray(1e6, 1e6 + 5000)));
    check("confirms the copy on the disk", (await phone("check", P, "", digest)).text === "1");
    // one byte turns over, and neither size nor date shows it
    const fd = openSync(where, "r+"); writeSync(fd, Buffer.from([photo[2_000_000] ^ 1]), 0, 1, 2_000_000); closeSync(fd); utimesSync(where, new Date(at), new Date(at));
    check("finds a damaged copy", (await phone("check", P, "", digest)).text === "0");
    check("and a missing one", (await phone("check", "/Photos/2026/none.HEIC", "", digest)).text === "-2");
    check("an empty file is no problem", (await phone("send", "/Photos/2026/empty", f("empty"), at, 0, "")).text.startsWith("0 "));
    check("connects again after logging out", (await phone("again", "x")).text === "0");
    // iOS stops the app in the background, and its lines go dead without a word
    const ini = readFileSync(f("client.ini"), "utf8"), port = +/^url = \S+:(\d+)/m.exec(ini)[1], lines = [];
    const wire = net.createServer((a) => { const b = net.connect(port, "127.0.0.1"), l = { dead: false }, on = (x, y) => x.on("data", (d) => l.dead || y.write(d)).on("error", () => {}).on("close", () => l.dead || y.destroy()); lines.push(l); on(a, b); on(b, a); }).listen(port + 700);
    mkdirSync(f("iced")); writeFileSync(f("iced/client.ini"), ini.replace(/^(url = \S+:)\d+/m, `$1${port + 700}`), { mode: 0o600 });
    for (const [when, wait] of [["right after its start", 300], ["later", 3000]]) {
      const iced = spawn(path.join(bin, "phone"), [f("iced"), "frozen", "x"]); let said = ""; iced.stdout.on("data", (d) => (said += d));
      await until("the phone", () => /ready/.test(said), 25000); await sleep(wait);
      iced.kill("SIGSTOP"); for (const l of lines.splice(0)) l.dead = true; await sleep(28000); iced.kill("SIGCONT");
      await until("the phone after its sleep", () => /ready\s+\S+ \d+/.test(said), 95000).catch(() => {});
      const [, how, ms] = /ready\s+(\S+) (\d+)/.exec(said) ?? [];
      check(`an app that iOS had stopped ${when} is back at once (${ms} ms)`, how === "0" && ms < 3000, said);
      iced.kill("SIGKILL");
    }
    wire.close();
  }

  // --- lockout, logout, restart
  hub.kill("SIGTERM");
  await until("the hub to stop", () => hub.code !== undefined);
  check("the hub stops cleanly", hub.code === 0, hub.log.slice(-1500));
  const hub2 = start("yyfs-hub", ["-c", f("hub.ini"), "-v"]);
  await until("the hub", () => /yyfs-hub .*NAS/.test(hub2.log));
  check("logins survive a hub restart", cli(["turn"]).code === 0);
  await until("the NAS to come back by itself", () => /NAS home online/.test(hub2.log), 40000);
  check("the NAS reconnects by itself", true);
  const cookie = /session = (\S+)/.exec(readFileSync(f("client.ini"), "utf8"))[1];
  await get("/api/v1/logout", { method: "POST", headers: { cookie } });
  check("logging out ends the session", cli(["turn"]).code !== 0);
  let last;
  for (let i = 0; i < 7; i++) last = await login({ user: "anna", password: "wrong password", code: "000000" });
  check("locks out after too many wrong logins", last.status === 429);

  for (const p of procs) if (p.code === undefined) p.kill("SIGTERM");
  await sleep(800);
  const dirty = procs.filter((p) => /Sanitizer|runtime error/.test(p.log));
  check("no memory errors", !dirty.length, dirty.map((p) => p.log.slice(p.log.search(/ERROR|runtime error/)).slice(0, 3000)).join("\n"));
}

try {
  await main();
} catch (e) {
  failed++;
  console.log("FAIL", e.message);
  for (const p of procs) console.log(`--- ${path.basename(p.spawnfile)}\n${p.log.slice(-2500)}`);
} finally {
  for (const p of procs) if (p.code === undefined) p.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
