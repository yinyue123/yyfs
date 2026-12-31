// The web client in Chrome against a real hub and NAS.  node tests/web.mjs [build-dir] [screenshot-dir]
// Needs `bun run build:hub`, Chrome, root (the NAS runs as "nobody"), ffmpeg ($FFMPEG or on PATH) for previews and
// movies, and Transmission 4 on PATH, or an unpacked copy of its packages in $TRANSMISSION (their usr folder).
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import http from "node:http";
import path from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, ".."), shots = process.argv[3];
const dir = fs.mkdtempSync(path.join(tmpdir(), "yyfs-web-")), f = (n) => path.join(dir, n), base = "http://localhost:18090";
fs.chmodSync(dir, 0o755);
for (const b of ["yyfs-hub", "yyfsd"]) fs.copyFileSync(path.join(root, process.argv[2] ?? "build", b), f(b));
if (process.env.FFMPEG) { fs.copyFileSync(process.env.FFMPEG, f("ffmpeg")); fs.chmodSync(f("ffmpeg"), 0o755); }
const TR = process.env.TRANSMISSION, bt = !!TR || spawnSync("which", ["transmission-daemon"]).status === 0;
const tool = (n) => { if (!TR) return n; if (!fs.existsSync(f("tr"))) fs.cpSync(TR, f("tr"), { recursive: true }); fs.writeFileSync(f(n), `#!/bin/sh\nLD_LIBRARY_PATH=${f("tr/lib/x86_64-linux-gnu")} TRANSMISSION_WEB_HOME=/nonexistent exec ${f("tr/bin/" + n)} "$@"\n`, { mode: 0o755 }); return f(n); };
const procs = [];
let passed = 0, failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx_tabs = async (ctx) => { const p = await ctx.newPage(); await p.setViewport({ width: 390, height: 760, isMobile: true, hasTouch: true }); await p.evaluateOnNewDocument(() => { window.told = []; window.webkit = { messageHandlers: { yyfs: { postMessage: (m) => window.told.push(m) } } }; }); return p; };
const check = (name, ok, detail = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "\n     " + String(detail).slice(0, 1500)}`); };
const until = async (what, fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { const v = await fn(); if (v) return v; } throw new Error("timed out waiting for " + what); };
const soon = (fn, ms) => until("", fn, ms).catch(() => false);
const NOBODY = process.env.AS_ROOT ? ["env", []] : ["setpriv", ["--reuid=65534", "--regid=65534", "--clear-groups"]];
const start = (cmd, args) => { const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }); p.log = ""; p.stdout.on("data", (d) => (p.log += d)); p.stderr.on("data", (d) => (p.log += d)); p.on("exit", (c, s) => { p.code = c ?? s; }); procs.push(p); return p; };
/** OLD=1: as on a kernel without openat2 */
const OLD = process.env.OLD ? ["strace", "-D", "-f", "-qq", "-o", "/dev/null", "-e", "trace=openat2", "-e", "inject=openat2:error=ENOSYS"] : [];
const startNas = () => start(NOBODY[0], [...NOBODY[1], ...OLD, f("yyfsd"), "-c", f("nas.ini"), "-v"]);
const totp = (secret) => {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join(""), key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))), m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(m).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const own = (p) => spawnSync("chown", ["-R", "65534:65534", p]);

// Runs in a page without the app: speaks the protocol directly, with input the app would never send.
async function raw(script) {
  const ws = new WebSocket(location.origin.replace("http", "ws") + "/ws/client"), out = [];
  let pc, sid, n = 10; const calls = new Map(), data = new Map(), events = [];
  const send = (t, d, s, id) => ws.send(JSON.stringify({ t, id, sid: s, d }));
  const { ctrl, files } = await new Promise((done) => {
    let chain = Promise.resolve();
    ws.onmessage = (e) => { chain = chain.then(async () => {
      const m = JSON.parse(e.data);
      if (m.t === "devices") send("session.request", { device: m.d.devices[0].id }, undefined, 1);
      else if (m.t === "ack") sid = m.d.sid;
      else if (m.t === "session.ice") {
        pc = new RTCPeerConnection({ iceServers: m.d.ice_servers });
        pc.onicecandidate = (x) => x.candidate && send("signal", { type: "candidate", ...x.candidate.toJSON() }, sid);
        pc.ondatachannel = (x) => { const c = x.channel, fl = pc.createDataChannel("files"); fl.binaryType = "arraybuffer";
          c.onmessage = (y) => { const r = JSON.parse(y.data); if (r.id && calls.has(r.id)) { calls.get(r.id)(r); calls.delete(r.id); } else events.push(r); };
          fl.onmessage = (y) => { const i = new DataView(y.data).getUint32(0); data.set(i, (data.get(i) ?? 0) + y.data.byteLength - 4); };
          fl.onopen = () => done({ ctrl: c, files: fl }); };
      } else if (m.t === "signal" && m.d.type === "offer") { await pc.setRemoteDescription(m.d); await pc.setLocalDescription(); send("signal", { type: "answer", sdp: pc.localDescription.sdp }, sid); }
      else if (m.t === "signal") await pc.addIceCandidate({ candidate: m.d.candidate, sdpMid: m.d.sdpMid, sdpMLineIndex: m.d.sdpMLineIndex, usernameFragment: m.d.usernameFragment });
    }); };
  });
  const call = (t, d) => new Promise((r) => { const id = n++; calls.set(id, (m) => r({ ...m, id })); ctrl.send(JSON.stringify({ t, id, d })); });
  const event = async (id) => { for (let i = 0; i < 100; i++) { const e = events.find((x) => x.d.id === id); if (e) return e; await new Promise((r) => setTimeout(r, 30)); } return null; };
  const put = async (p, text, extra = {}, say = text.length) => { const a = await call("fs.write", { path: p, bytes: say, ...extra }); if (a.t !== "ack") return a; const b = new TextEncoder().encode(text), m = new Uint8Array(b.length + 4); new DataView(m.buffer).setUint32(0, a.id); m.set(b, 4); if (b.length) files.send(m); return event(a.id); };
  for (const [name, ...a] of script) out.push(name === "put" ? await put(...a) : name === "junk" ? (ctrl.send(a[0]), 0) : name === "bin" ? (files.send(new Uint8Array(a[0])), 0) : await call(name, ...a));
  pc.close(); ws.close();
  return out;
}

async function main() {
  fs.writeFileSync(f("hub.ini"), `[server]\nhost = localhost\nstate_dir = ${f("hub")}\n[http]\nlisten = 127.0.0.1:18090\nweb_root = ${path.join(root, "out")}\n[turn]\nlisten = 0.0.0.0:13490\npublic_ip = 127.0.0.1\nallow_private_peers = yes\n`);
  const add = spawnSync(f("yyfs-hub"), ["-c", f("hub.ini"), "adduser", "anna"], { input: "a long password\n", encoding: "utf8" }), secret = /^ {2}([A-Z2-7]{32})$/m.exec(spawnSync(f("yyfs-hub"), ["-c", f("hub.ini"), "twostep", "anna", "on"], { encoding: "utf8" }).stdout)[1];
  fs.mkdirSync(f("nas")); fs.mkdirSync(f("files"));
  fs.writeFileSync(f("nas.ini"), `[nas]\nstate_dir = ${f("nas")}\n[files]\nroot = ${f("files")}\n[terminal]\nshell = /bin/bash\n${bt ? `[bt]\nprogram = ${tool("transmission-daemon")}\nport = 51718\n` : ""}${process.env.FFMPEG ? `[media]\nffmpeg = ${f("ffmpeg")}\n` : ""}`);
  const disk = f("files/anna"), D = (p) => path.join(disk, p), has = (p) => fs.existsSync(D(p)), text = (p) => (has(p) ? fs.readFileSync(D(p), "utf8") : null);
  let nas, hub = start(f("yyfs-hub"), ["-c", f("hub.ini"), "-v"]);
  await until("the hub", () => /yyfs-hub .*NAS/.test(hub.log));

  const browser = await puppeteer.launch({ executablePath: spawnSync("which", ["google-chrome"], { encoding: "utf8" }).stdout.trim(), args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"], defaultViewport: { width: 1360, height: 850 } });
  try {
    const page = await browser.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const shot = async (n) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, n + ".png") }); } };
    try {
    const see = (t, ms = 15000) => page.waitForFunction((x) => document.body.innerText.includes(x), { timeout: ms }, t).then(() => true, () => false);
    const click = async (sel) => { const e = await page.waitForSelector(sel, { timeout: 8000, visible: true }); await e.evaluate((x) => x.click()); };
    const label = (l) => click(`[aria-label="${l}"]`);
    const dock = (l) => click(`.dock [aria-label="${l}"], .dock [title="${l}"]`);
    const byText = (t, sel = "button") => page.waitForFunction((x, s) => { const e = [...document.querySelectorAll(s)].find((b) => b.textContent.trim().startsWith(x) && b.offsetParent && !b.closest("[inert]")); if (e) e.click(); return !!e; }, { timeout: 8000 }, t, sel);
    await page.goto(base);
    // --- sign in, pair
    check("asks to sign in", await see("Sign in"));
    await shot("1-signin");
    const inputs = await page.$$(".signin input");
    check("asks only for name and password", inputs.length === 2);
    for (const [i, v] of [[0, "anna"], [1, "a wrong password"]]) await inputs[i].type(v);
    await page.keyboard.press("Enter");
    check("says when the login is wrong", await page.waitForSelector(".su-err", { timeout: 5000 }).then(() => true, () => false));
    await (await page.$('[autocomplete="current-password"]')).type("a long password");
    await click('[aria-label="Show password"]'); check("the eye shows the password", await page.$eval('[autocomplete="current-password"]', (e) => e.type === "text" && e.value === "a long password")); await shot("1-eye");
    await page.focus('[autocomplete="current-password"]'); await page.keyboard.press("Enter");
    const codeField = await page.waitForSelector('[autocomplete="one-time-code"]', { timeout: 5000 }).catch(() => null); check("then asks for the code, in a step of its own", codeField && (await page.$$(".signin input")).length === 1); await shot("1-code");
    await codeField.type(totp(secret));
    await page.keyboard.press("Enter");
    const cmd = await until("the pairing command", () => page.$eval(".signin-cmd", (e) => (e.textContent.startsWith("yyfsd") ? e.textContent : ""), ).catch(() => ""));
    await shot("2-pair");
    const pair = spawnSync(f("yyfsd"), ["-c", f("nas.ini"), ...cmd.split(" ").slice(1)], { encoding: "utf8" });
    check("pairs with the command on the screen", pair.status === 0, pair.stdout + pair.stderr);
    for (const p of ["nas.ini", "nas", "files"]) own(f(p));
    nas = startNas();
    check("goes on to the desktop by itself", await page.waitForSelector(".menubar", { timeout: 20000 }).then(() => true, () => false), nas.log);
    check("shows a direct connection", await page.waitForSelector('[aria-label="Connected: Direct"]', { timeout: 5000 }).then(() => true, () => false));

    // --- files change on the NAS and show up here
    await page.evaluate(() => { window.__n = 0; });
    const jpg = await sharp(randomBytes(1500 * 1000 * 3), { raw: { width: 1500, height: 1000, channels: 3 } }).resize(4000, 2667).jpeg({ quality: 92 }).withExif({ IFD0: { Copyright: "x" } }).toBuffer();
    fs.writeFileSync(D("Photos/Mountain.jpg"), jpg);
    fs.mkdirSync(D("Photos/Trip")); for (let i = 0; i < 40; i++) fs.writeFileSync(D(`Photos/Trip/p${i}.jpg`), await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: i * 6, g: 120, b: 200 - i * 4 } } }).jpeg().toBuffer());
    fs.writeFileSync(D("Documents/Plan.txt"), "first line\n");
    fs.copyFileSync(path.join(root, "public/samples/movies/tidal.mp4"), D("Movies/Tidal.mp4"));
    own(disk);
    await dock("Files"); await byText("Documents", ".side-row");
    check("a file made on the NAS appears", await see("Plan.txt"));
    await label("New folder"); await page.waitForSelector("input.rename"); await page.keyboard.type("Ideas"); await page.keyboard.press("Enter");
    check("makes and renames a folder", await soon(() => has("Documents/Ideas") && !has("Documents/New Folder")));
    const big = randomBytes(150e6); fs.writeFileSync(f("big.bin"), big); fs.writeFileSync(f("note.md"), "# hi\n"); fs.utimesSync(f("note.md"), 1.6e9, 1.6e9);
    const [chooser] = await Promise.all([page.waitForFileChooser(), label("Upload")]);
    await chooser.accept([f("big.bin"), f("note.md")]);
    await soon(() => page.$(".xfers .meter"), 3000).then((x) => check("shows upload progress", x));
    await shot("3-upload");
    check("uploads arrive complete, with their date", await soon(() => has("Documents/note.md") && has("Documents/big.bin") && fs.readFileSync(D("Documents/big.bin")).equals(big) && Math.abs(fs.statSync(D("Documents/note.md")).mtimeMs - 1.6e12) < 1000, 60000));
    check("no unfinished uploads are left", fs.readdirSync(D("Documents/.yyfs/tmp")).length === 0);
    // Trash and back
    await page.evaluate(() => { const e = [...document.querySelectorAll("[data-item]")].find((x) => x.getAttribute("aria-label") === "note.md"); e.focus(); e.click(); });
    await page.keyboard.press("Delete");
    check("moves to the Trash and remembers the place", await soon(() => has(".Trash/note.md") && text(".Trash/.yyfs/from/note.md") === "/Documents/note.md"));
    await page.reload(); await page.waitForSelector(".menubar", { timeout: 20000 });
    await dock("Files"); await byText("Trash", ".side-row"); await see("note.md");
    await page.evaluate(() => { const e = [...document.querySelectorAll("[data-item]")].find((x) => x.getAttribute("aria-label") === "note.md"); e.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 500, clientY: 300 })); });
    await byText("Put Back", "[role=menuitem], .menu button");
    check("puts it back after a reload", await soon(() => has("Documents/note.md") && !has(".Trash/note.md")));

    // --- editing, and two people at once
    await byText("Documents", ".side-row"); await see("Plan.txt");
    await page.evaluate(() => { const e = [...document.querySelectorAll("[data-item]")].find((x) => x.getAttribute("aria-label") === "Plan.txt"); e.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    const area = await page.waitForSelector("textarea", { timeout: 8000 });
    await page.waitForFunction(() => document.querySelector("textarea").value.includes("first line"));
    await area.focus(); await page.keyboard.down("Control"); await page.keyboard.press("End"); await page.keyboard.up("Control"); await page.keyboard.type("typed in the browser");
    check("saves what is typed", await soon(() => text("Documents/Plan.txt") === "first line\ntyped in the browser"), text("Documents/Plan.txt"));
    await sleep(500);
    await page.keyboard.type(" mine"); fs.writeFileSync(D("Documents/Plan.txt"), "changed on another computer\n");
    const both = () => fs.readdirSync(D("Documents")).filter((n) => n.startsWith("Plan (conflict"));
    check("keeps both versions of a file changed twice", await soon(() => both().length === 1 && /mine$/.test(text("Documents/" + both()[0])) && text("Documents/Plan.txt") === "changed on another computer\n"), fs.readdirSync(D("Documents")));
    await page.keyboard.type(" more");
    check("and goes on editing the second copy", await soon(() => both().length === 1 && /mine more$/.test(text("Documents/" + both()[0]))), both());

    // --- terminal
    await dock("Terminal"); await page.waitForSelector(".xterm-helper-textarea");
    const screen = () => page.$eval(".xterm-rows", (e) => e.innerText);
    await soon(async () => /\$/.test(await screen()));
    await page.type(".xterm-helper-textarea", "id -un; pwd; echo $((6*7)) > Documents/answer.txt; sleep 1000 &\n");
    check("a real shell on the NAS, as the user yyfsd runs as, in your folder", (await soon(() => text("Documents/answer.txt") === "42\n")) && (await soon(async () => (process.env.AS_ROOT ? /^root$/m : /nobody/).test(await screen()) && (await screen()).includes("/files/anna"))), await screen());
    await shot("4-terminal");
    await page.type(".xterm-helper-textarea", "export KEPT=yes\n"); await sleep(400);
    await page.reload(); await page.waitForSelector(".menubar", { timeout: 20000 });
    await dock("Terminal"); await page.waitForSelector(".xterm-helper-textarea"); await sleep(600);
    await page.type(".xterm-helper-textarea", "echo kept=$KEPT\n");
    check("the shell survives a reload", await soon(async () => (await screen()).includes("kept=yes")), await screen());

    // --- photos
    await dock("Photos"); 
    if (process.env.FFMPEG || spawnSync("ffmpeg", ["-version"]).status === 0) {
      check("shows small versions of photos", await soon(() => page.evaluate(() => { const i = [...document.querySelectorAll(".ph img")]; return i.length > 8 && i.slice(0, 8).every((x) => x.naturalWidth > 0 && x.naturalWidth <= 400); }), 20000));
      await shot("5-photos");
      await label("Mountain.jpg");
      const width = () => page.evaluate(() => document.querySelector(".stage img")?.naturalWidth ?? 0);
      check("opens a photo in a medium size", await soon(async () => (await width()) === 2048, 20000), await width());
      await shot("6-viewer");
      await byText("Original");
      check("the original comes when asked for", await soon(async () => (await width()) === 4000), await width());
      check("previews are kept in .yyfs", fs.readdirSync(D("Photos/.yyfs/thumbs")).filter((n) => /-400\.jpg$/.test(n)).length > 0);
    } else console.log("skip previews: no ffmpeg");
    // --- a movie, played piece by piece
    await dock("Movies"); await page.waitForSelector(".mv"); await click(".mv");
    const time = () => page.evaluate(() => { const v = document.querySelector("video"); return v ? [v.currentTime, v.duration, v.currentSrc.includes("/nas/file/"), v.error?.message] : []; });
    check("plays a movie without loading it all first", await soon(async () => { const t = await time(); return t[0] > 0.5 && t[2]; }, 15000), JSON.stringify(await time()));
    await page.evaluate(() => { const v = document.querySelector("video"); v.currentTime = v.duration - 2; });
    check("jumps to another place in it", await soon(async () => { const t = await time(); return t[0] > t[1] - 1.8; }), JSON.stringify(await time()));
    await shot("7-movie");

    // --- movies the browser cannot play, other resolutions, speed
    if (process.env.FFMPEG || spawnSync("ffmpeg", ["-version"]).status === 0) {
      const ff = process.env.FFMPEG ? f("ffmpeg") : "ffmpeg", make = (name, ...codec) => { const r = spawnSync(ff, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=90", "-f", "lavfi", "-i", "sine=frequency=440:duration=90", ...codec, f(name)], { encoding: "utf8" }); if (r.status) throw new Error(r.stderr); fs.renameSync(f(name), D("Movies/" + name)); };
      make("Old film.avi", "-c:v", "mpeg4", "-q:v", "6", "-c:a", "libmp3lame"); make("Cinema sound.mkv", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "ac3"); own(disk);
      const vid = () => page.evaluate(() => { const v = document.querySelector("video"); return v ? { t: v.currentTime, d: v.duration, h: v.videoHeight, rate: v.playbackRate, paused: v.paused, conv: v.src.startsWith("blob:"), sound: v.webkitAudioDecodedByteCount, err: v.error?.message ?? document.querySelector(".player .empty")?.innerText } : {}; });
      const film = async (name) => { await label("Back to Movies").catch(() => {}); await see(name); await page.evaluate((x) => [...document.querySelectorAll(".mv")].find((e) => e.innerText.includes(x)).click(), name); };
      const plays = async (test, ms = 15000) => { let a = await vid(); return soon(async () => { const b = await vid(), ok = b.t > (a.t ?? 0) + 0.3 && b.t < (a.t ?? 0) + 5 && test(b); if (!(b.t >= a.t && b.t < a.t + 5)) a = b; return ok; }, ms); };
      const jump = (t) => page.evaluate((x) => { document.querySelector("video").currentTime = x; }, t), menu = async (l, item) => { await label(l); await byText(item, "[role^=menuitem], .menu button"); };
      const ffs = () => spawnSync("pgrep", ["-fc", "pipe:1"], { encoding: "utf8" }).stdout.trim();
      await film("Old film");
      check("converts an old film while it plays", await plays((v) => v.conv && v.h === 720 && v.sound > 0 && Math.abs(v.d - 90) < 1), JSON.stringify(await vid()) + nas.log.slice(-600));
      let t0 = Date.now(); await jump(70);
      check("jumps ahead in it", await plays((v) => v.t > 70 && v.t < 76), JSON.stringify(await vid())); console.log(`     playing again after ${Date.now() - t0} ms`);
      await jump(20); check("and back", await plays((v) => v.t > 20 && v.t < 26), JSON.stringify(await vid()));
      await menu("Playback speed", "2×");
      await menu("Resolution", "480p");
      check("changes the resolution at the same place, and keeps the speed", await plays((v) => v.h === 480 && v.t > 20 && v.t < 40 && v.rate === 2), JSON.stringify(await vid()));
      await shot("7b-converted");
      nas.kill("SIGKILL"); await sleep(1500); nas = startNas(); await page.waitForSelector('[aria-label="Connected: Direct"]', { timeout: 40000 }); await jump(75);
      check("goes on after the NAS was away", await plays((v) => v.t > 75 && v.h === 480, 25000), JSON.stringify(await vid()));
      check("plays to the end", await soon(async () => { const v = await vid(); return v.t > v.d - 0.3 && v.d > 89; }, 25000), JSON.stringify(await vid()));
      await menu("Playback speed", "1×"); await film("Cinema sound");
      check("converts a film whose sound the browser lacks", await plays((v) => v.conv && v.sound > 0 && v.h === 480), JSON.stringify(await vid()));
      await page.keyboard.press("Space"); await sleep(1500);
      check("a paused film waits", (await vid()).paused, JSON.stringify(await vid()));
      await film("Tidal"); await soon(async () => (await vid()).t > 0.2);
      await menu("Resolution", "360p"); check("makes a playable film smaller too", await soon(async () => { const v = await vid(); return v.conv && v.h === 360 && v.t > 0; }), JSON.stringify(await vid()));
      await menu("Resolution", "Original"); check("and goes back to the original", await soon(async () => { const v = await vid(); return !v.conv && v.h > 360 && v.t > 0; }), JSON.stringify(await vid()));
      check("no conversion is left running", await soon(() => ffs() === "0", 3000), ffs());
    } else console.log("skip converting: no ffmpeg");

    // --- BitTorrent: another Transmission on this machine has the files, and a small tracker introduces them
    if (bt) {
      const ip = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal).address;
      const peers = Buffer.concat([51718, 51719].map((p) => Buffer.from([...ip.split(".").map(Number), p >> 8, p & 255])));
      const tracker = http.createServer((q, r) => r.end(Buffer.concat([Buffer.from("d8:intervali5e5:peers12:"), peers, Buffer.from("e")]))); await new Promise((r) => tracker.listen(0, r));
      const share = f("share"); fs.mkdirSync(path.join(share, "Holiday"), { recursive: true });
      const film = randomBytes(6e6); fs.writeFileSync(path.join(share, "Film.bin"), film); fs.writeFileSync(path.join(share, "Holiday/a.txt"), "aaa"); fs.writeFileSync(path.join(share, "Holiday/b.bin"), randomBytes(300000)); fs.writeFileSync(path.join(share, "Slow.bin"), randomBytes(5e6)); fs.writeFileSync(path.join(share, "Gone.bin"), randomBytes(5e6));
      const made = {}; for (const n of ["Film.bin", "Holiday", "Slow.bin", "Gone.bin"]) { const r = spawnSync(tool("transmission-create"), ["-o", f(n + ".torrent"), "-t", `http://${ip}:${tracker.address().port}/announce`, path.join(share, n)], { encoding: "utf8" }); if (r.status) throw new Error(r.stderr + r.stdout); }
      for (const n of ["Film.bin", "Holiday", "Slow.bin", "Gone.bin"]) made[n] = /urn:btih:([0-9a-fA-F]{40})/.exec(spawnSync(tool("transmission-show"), ["-m", f(n + ".torrent")], { encoding: "utf8" }).stdout)?.[1]?.toLowerCase();
      fs.mkdirSync(f("seed")); fs.mkdirSync(f("seed/watch")); for (const n of ["Film.bin", "Holiday"]) fs.copyFileSync(f(n + ".torrent"), f(`seed/watch/${n}.torrent`));
      fs.writeFileSync(f("seed/settings.json"), JSON.stringify({ "rpc-port": 51720, "rpc-bind-address": "127.0.0.1", "peer-port": 51719, "download-dir": share, "watch-dir": f("seed/watch"), "watch-dir-enabled": true, "dht-enabled": false, "utp-enabled": false }));
      const seeder = start(tool("transmission-daemon"), ["-f", "-g", f("seed")]);
      fs.writeFileSync(D("Downloads/Film.bin"), "was here before"); own(disk);
      await dock("Downloads"); check("the Downloads app opens", await see("Nothing is downloading", 20000), await page.evaluate(() => document.querySelector(".bt")?.innerText) + nas.log.slice(-500));
      await page.type('[aria-label="Magnet link"]', "https://example.com/film"); await page.keyboard.press("Enter");
      check("says what is not a magnet link", await see("This is not a magnet link"));
      await page.$eval('[aria-label="Magnet link"]', (e) => e.select()); await page.type('[aria-label="Magnet link"]', `magnet:?xt=urn:btih:${made["Film.bin"]}&dn=Film.bin&tr=${encodeURIComponent(`http://${ip}:${tracker.address().port}/announce`)}`); await page.keyboard.press("Enter");
      const add = async (n) => { const [c] = await Promise.all([page.waitForFileChooser(), label("Add a torrent file")]); await c.accept([f(n + ".torrent")]); };
      await sleep(500); await add("Holiday");
      await see("Holiday"); await shot("7c-downloads");
      check("downloads from a magnet link, and leaves the older file alone", await soon(() => has("Downloads/Film 2.bin") && fs.readFileSync(D("Downloads/Film 2.bin")).equals(film) && text("Downloads/Film.bin") === "was here before", 90000), fs.readdirSync(D("Downloads")) + (await page.evaluate(() => document.querySelector(".bt")?.innerText)));
      check("downloads a folder from a torrent file", await soon(() => text("Downloads/Holiday/a.txt") === "aaa" && has("Downloads/Holiday/b.bin"), 30000), fs.readdirSync(D("Downloads")));
      check("says so, and tidies up", (await see("Nothing is downloading")) && !fs.readdirSync(D("Downloads")).some((n) => n.endsWith(".torrent")) && fs.readdirSync(D("Downloads/.yyfs/bt")).length === 0);
      await add("Slow.bin"); await see("Slow.bin"); await add("Slow.bin"); check("notices a second time", await see("downloading this already"));
      await label("Pause Slow.bin"); check("pauses", await see("Paused"));
      await add("Gone.bin"); await see("Gone.bin"); await label("Remove Gone.bin"); await byText("Really remove"); check("removes, with its parts", await soon(() => fs.readdirSync(D("Downloads/.yyfs/bt")).length === 1));
      await shot("7d-downloads");
      nas.kill("SIGTERM"); await soon(() => nas.code !== undefined, 12000); check("Transmission ends with yyfsd", spawnSync("pgrep", ["-f", f("nas/bt")]).status === 1); nas = startNas(); await page.waitForSelector('[aria-label="Connected: Direct"]', { timeout: 40000 });
      check("downloads survive a restart", (await see("Slow.bin")) && (await see("Paused")));
      await label("Resume Slow.bin"); fs.copyFileSync(f("Slow.bin.torrent"), f("seed/watch/Slow.bin.torrent"));
      check("and are completed", await soon(() => has("Downloads/Slow.bin") && fs.statSync(D("Downloads/Slow.bin")).size === 5e6, 120000), await page.evaluate(() => document.querySelector(".bt")?.innerText));
      const st = fs.statSync(f("nas/bt/rpc.sock")); check("only the NAS user can control it", (st.mode & 0o077) === 0 && st.uid === (process.env.AS_ROOT ? 0 : 65534), st.mode.toString(8));
      seeder.kill("SIGTERM"); tracker.close(); tracker.closeAllConnections();
    } else console.log("skip BitTorrent: no transmission-daemon");

    // --- settings and the line
    await page.click('.line-m > button'); await sleep(2300);
    check("the icon in the menu bar says how it is connected", /Direct/.test(await page.$eval(".line-m > button", (e) => e.innerText)) && /Connected: Direct[^]*Delay[^]*ms[^]*NAS address\s+[\d.\[\]a-f:]+:\d+/.test(await page.$eval(".line-pop", (e) => e.innerText)), await page.$eval(".line-pop", (e) => e.innerText)); await shot("8-line-direct"); const direct = await page.$eval(".line-pop .sel", (e) => e.innerText);
    fs.writeFileSync(D("Documents/big.bin"), randomBytes(60e6)); own(disk);
    let top = 0; const go = page.evaluate(async () => { for (let i = 0; i < 1; i++) await fetch("/nas/file/Documents/big.bin?v=1&type=application/octet-stream").then((r) => r.arrayBuffer()).catch(() => {}); });
    for (let i = 0; i < 30; i++) { top = Math.max(top, +(/↓ ([\d.]+) MB/.exec(await page.$eval(".line-s", (e) => e.innerText))?.[1] ?? 0)); if (i === 12) await shot("8-line-speed"); await sleep(100); } await Promise.race([go, sleep(15000)]);
    check(`and how fast it is (${top} MB/s)`, top >= 1); check("which goes back to nothing", await soon(async () => /↓ 0 KB/.test(await page.$eval(".line-s", (e) => e.innerText)), 8000)); fs.rmSync(D("Documents/big.bin"));
    await byText("Connection Settings…", ".line-pop button");
    check("Settings shows the connection", (await see("Your own TURN servers")) && (await see("Always use a TURN server")));
    await label("Always use a TURN server");
    check("switches to TURN and back while in use", (await page.waitForSelector('[aria-label^="Connected: Relay"]', { timeout: 15000 }).then(() => true, () => false)) && (await page.click(".line-m > button"), await sleep(2300), await shot("8-line-relay"), (await page.$eval(".line-pop .sel", (e) => e.innerText)) !== direct, /^Relay/.test(await page.$eval(".line-m > button", (e) => e.innerText.trim())) && /Relay address\s+[\d.\[\]a-f:]+:\d+\s+TURN server/.test(await page.$eval(".line-pop", (e) => e.innerText))) && (await page.keyboard.press("Escape"), true) && (await label("Always use a TURN server"), await page.waitForSelector('[aria-label="Connected: Direct"]', { timeout: 15000 }).then(() => true, () => false)));
    await shot("8-settings");
    nas.kill("SIGKILL");
    check("notices when the NAS goes away", await page.waitForSelector(".xfers", { timeout: 40000 }).then(() => true, () => false));
    fs.writeFileSync(D("Documents/While away.txt"), "x"); own(disk);
    nas = startNas();
    check("comes back by itself", await page.waitForSelector('[aria-label="Connected: Direct"]', { timeout: 40000 }).then(() => true, () => false));
    await dock("Files"); await byText("Documents", ".side-row");
    check("and shows what changed meanwhile", await see("While away.txt"));

    // --- routes that only one side knows
    for (const [name, hook, want] of [
      ["says Relay when only the browser uses one", () => { const O = RTCPeerConnection; window.RTCPeerConnection = class extends O { constructor(c) { super({ ...c, iceTransportPolicy: "relay" }); } setConfiguration(c) { super.setConfiguration({ ...c, iceTransportPolicy: "relay" }); } }; }, /Connected: Relay \(TURN over[^]*Relay address\s+[\d.]+:\d+\s+TURN server/],
      ["shows an address that the browser hides", () => { const O = RTCPeerConnection; window.RTCPeerConnection = class extends O { addIceCandidate(c) { return / typ (host|srflx)/.test(c.candidate) ? Promise.resolve() : super.addIceCandidate(c); } getStats() { return super.getStats().then((r) => { window.hid = [...r.values()].some((s) => s.type === "remote-candidate" && s.candidateType === "prflx" && !s.address); return r; }); } }; }, /Connected: Direct[^]*NAS address\s+[\d.]+:\d+/],
      ["also with an older NAS", () => { const O = RTCPeerConnection, P = JSON.parse; JSON.parse = (...a) => { const v = P(...a); if (v?.d?.address) delete v.d.address; return v; }; window.RTCPeerConnection = class extends O { addIceCandidate(c) { return / typ (host|srflx)/.test(c.candidate) ? Promise.resolve() : super.addIceCandidate(c); } }; }, /Connected: Direct[^]*NAS address\s+[\d.]+\s/],
    ]) {
      const q = await page.browserContext().newPage(); await q.setViewport({ width: 1300, height: 800 }); await q.evaluateOnNewDocument(hook); await q.goto(base);
      await q.waitForSelector(".line-m > button", { timeout: 20000 }); await q.waitForSelector('[aria-label^="Connected: "]', { timeout: 20000 }).catch(() => {}); await sleep(500); await q.click(".line-m > button");
      const says = () => q.$eval(".line-pop", (e) => e.innerText).catch((e) => String(e));
      check(name, await soon(async () => want.test(await says()), 9000), await says()); if (/hides/.test(name)) check("which it did hide", await soon(() => q.evaluate("window.hid"), 5000));
      if (shots) await q.screenshot({ path: path.join(shots, /hides/.test(name) ? "8-line-hidden.png" : "8-line-mine.png") }); await q.close();
    }

    // --- phone
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true }); await page.reload();
    await page.waitForSelector(".is-phone", { timeout: 20000 }); await sleep(800); await shot("9-phone");
    check("works in the phone layout", !!(await page.$(".is-phone")));
    await page.click('.status [aria-label="Control Center"]'); await sleep(2300); check("its Control Center shows the connection", /Direct[^]*Download[^]*KB/.test(await page.$eval(".cc-line", (e) => e.innerText).catch(() => ""))); await shot("9-phone-line");

    // --- notes are files, which the phone app shows too
    await page.setViewport({ width: 1360, height: 850 });
    await page.evaluate(() => localStorage.setItem("yyfs-notes", JSON.stringify({ state: { notes: [{ id: "n77", at: 1700000000000, html: "<h2>From the browser</h2><p>kept &lt;safe&gt;</p>" }] }, version: 0 })));
    fs.mkdirSync(D("Documents/Notes"), { recursive: true });
    const phone = "Shopping\nmilk and **bread**\n\n- [ ] eggs\n- [x] tea\n  - [ ] green\n\n3. three\n4. four\n> said\n2*3*4 a_b_c <b>\n";
    fs.writeFileSync(D("Documents/Notes/Note phone.md"), phone); own(disk);
    await page.reload(); await page.waitForSelector(".menubar", { timeout: 20000 }); await dock("Notes");
    const N = () => fs.readdirSync(D("Documents/Notes")), body = () => page.$eval(".note-body", (e) => e.innerText).catch(() => "");
    check("shows a note written on the phone", await soon(async () => (await page.$$eval(".notes .li b", (l) => l.map((e) => e.innerText))).includes("Shopping"), 10000));
    check("moves the notes of an older version to the NAS, once", await soon(() => N().filter((n) => fs.readFileSync(D("Documents/Notes/" + n), "utf8") === "## From the browser\nkept <safe>\n").length === 1, 10000) && N().length === 2, N());
    await page.evaluate(() => [...document.querySelectorAll(".notes .li")].find((e) => e.innerText.includes("Shopping")).click()); await soon(async () => /green/.test(await body()));
    await page.click(".note-body p"); await page.keyboard.press("End"); await page.keyboard.type(" list");
    check("an edit goes to the file, and nothing else in it changes", await soon(() => text("Documents/Notes/Note phone.md") === phone.replace("Shopping", "Shopping list"), 10000), JSON.stringify(text("Documents/Notes/Note phone.md")));
    await sleep(1500); fs.writeFileSync(D("Documents/Notes/Note phone.md"), "Shopping\nchanged on the phone\n"); own(disk);
    check("shows what the phone changes meanwhile", await soon(async () => /changed on the phone/.test(await body()), 15000), await body()); await shot("8-notes");
    await page.click('.notes [aria-label="New note"]'); await sleep(1200); await page.click(".note-body"); await page.keyboard.type("Second"); await page.keyboard.press("Enter"); await page.keyboard.type("line");
    check("a new note is a file", await soon(() => N().some((n) => fs.readFileSync(D("Documents/Notes/" + n), "utf8") === "Second\nline\n"), 10000), N().map((n) => fs.readFileSync(D("Documents/Notes/" + n), "utf8")));
    await page.reload(); await page.waitForSelector(".menubar", { timeout: 20000 }); await dock("Notes"); await sleep(2500); check("reloading moves nothing twice", N().length === 3, N());

    // --- in the phone app: open apps are tabs
    const tab = await ctx_tabs(page.browserContext());
    await tab.goto(base + "/#in=tabs&app=code"); await tab.waitForSelector(".ptabs .ptab.on", { timeout: 20000 });
    const names = () => tab.$$eval(".ptabs .ptab", (l) => l.map((e) => (e.classList.contains("on") ? "*" : "") + e.innerText.trim())), told = () => tab.evaluate("told.join()"), press = (l) => tab.click(`.ptabs [aria-label="${l}"]`);
    const tabsAre = (...w) => soon(async () => (await names()).join() === w.join(), 6000);
    check("the phone app starts with one tab", await tabsAre("*Code") && await told() === "tabs", [await names(), await told()]);
    await press("New tab"); check("+ shows the desktop in a tab", await tabsAre("*Desktop", "Code"), await names());
    await tab.click('.home-grid [aria-label="Settings"], .tray [aria-label="Settings"]'); check("an app opens in a tab of its own", await tabsAre("Desktop", "Code", "*Settings"), await names());
    await tab.evaluate('yyfsOpen({ file: "/Documents/While away.txt" })'); check("the app opens a file in a tab", await tabsAre("Desktop", "Code", "Settings", "*While away.txt"), await names());
    await sleep(700); if (shots) await tab.screenshot({ path: path.join(shots, "9-tabs.png") });
    check("Home and + stay in view beside many tabs", await tab.evaluate(() => ["Home", "New tab"].every((l) => { const e = document.querySelector(`.ptabs [aria-label="${l}"]`), r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })));
    await tab.evaluate(() => [...document.querySelectorAll(".ptab [role=tab]")].find((e) => e.innerText.includes("Code")).click()); check("switches", await tabsAre("Desktop", "*Code", "Settings", "While away.txt"), await names());
    await sleep(500); if (shots) await tab.screenshot({ path: path.join(shots, "9-tabs-code.png") });
    await press("Close Code"); check("closing one shows its neighbour", await tabsAre("Desktop", "*Settings", "While away.txt"), await names());
    await press("Close Desktop"); await press("Home"); check("Home leaves the tabs open", await tabsAre("*Settings", "While away.txt") && await told() === "tabs,home", [await names(), await told()]);
    await press("Close Settings"); await tabsAre("*While away.txt"); await press("Close While away.txt");
    check("closing the last one goes back to the phone's own home screen", await soon(async () => await told() === "tabs,home,close", 6000), await told());
    await tab.evaluate("yyfsOpen({})"); check("and the desktop opens again", await tabsAre("*Desktop"), await names());
    await press("Close Desktop"); check("closing the desktop alone goes back too", await soon(async () => await told() === "tabs,home,close,close", 6000), await told());
    await tab.close();
    // the phone app loads the page before someone needs it
    const pre = await ctx_tabs(page.browserContext());
    await pre.goto(base + "/#in=tabs&wait=1"); await pre.waitForFunction("window.yyfsOpen", { timeout: 20000 }); await sleep(1000);
    check("a page that waits opens nothing, and does not go away", await pre.$$eval(".ptab", (l) => l.length) === 0 && await pre.evaluate("told.join()") === "tabs", await pre.evaluate("told.join()"));
    const began = Date.now(); await pre.evaluate('void yyfsOpen({ app: "word" })'); await pre.waitForSelector(".ptab.on", { timeout: 5000 });
    check(`then an app opens at once (${Date.now() - began} ms)`, Date.now() - began < 1000);
    await pre.goto("about:blank"); await pre.goto(base + "/#in=tabs&wait=1", { waitUntil: "domcontentloaded" }); await pre.waitForFunction("window.yyfsTabs && !window.yyfsOpen", { timeout: 20000, polling: 5 }).catch(() => {});
    await pre.evaluate('history.replaceState(null, "", "#in=tabs&app=settings")'); check("what was asked while it connects opens then", await soon(async () => (await pre.$$eval(".ptab", (l) => l.map((e) => e.innerText.trim()))).join() === "Settings", 15000));
    // iOS stops it for a while
    const all = (p) => [p, ...spawnSync("pgrep", ["-P", p], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).flatMap(all)], chrome = all(String(browser.process().pid));
    for (const p of chrome) process.kill(+p, "SIGSTOP"); await sleep(30000); for (const p of chrome.reverse()) process.kill(+p, "SIGCONT");
    const woke = Date.now(); await sleep(1100); fs.writeFileSync(D("Documents/After sleep.txt"), "x"); own(disk);
    await pre.evaluate('void yyfsOpen({ file: "/Documents/After sleep.txt" })'); const back = await soon(async () => (await pre.$$eval(".ptab", (l) => l.map((e) => e.innerText.trim()))).some((n) => n.includes("After sleep")), 30000);
    check(`after a sleep the page is connected again soon (${Date.now() - woke} ms)`, back && Date.now() - woke < 6000);
    await pre.close();

    // --- someone else in the family
    await page.setViewport({ width: 1360, height: 850 }); await page.reload(); await page.waitForSelector(".menubar", { timeout: 20000 });
    await dock("Settings"); await byText("Users", ".side-row");
    await page.type('[aria-label="User name to invite"]', "mom"); await page.keyboard.press("Enter");
    const link = await until("the invitation", () => page.$eval(".join-link code", (e) => e.textContent).catch(() => ""));
    check("shows who was invited", await see("Invited, has not joined yet")); await shot("10-invite");
    check("hub.ini does not hold a working link", !fs.readFileSync(f("hub.ini"), "utf8").includes(link.split("=")[1]));
    const theirs = await browser.createBrowserContext(), mom = await theirs.newPage(); mom.on("pageerror", (e) => errors.push("mom: " + e));
    const mshot = async (n) => { if (shots) await mom.screenshot({ path: path.join(shots, n + ".png") }); };
    await mom.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await mom.goto(link); await mom.waitForSelector(".signin input.field", { timeout: 10000 });
    const fields = await mom.$$(".signin input.field");
    await fields[0].type("short"); await fields[1].type("short"); await mom.keyboard.press("Enter");
    check("asks for a longer password", await mom.waitForSelector(".su-err", { timeout: 5000 }).then(() => true, () => false));
    await fields[0].type(" but now longer"); await fields[1].type(" but now longer");
    await mshot("11-join");
    await mom.keyboard.press("Enter");
    check("joins with the link, on a phone", await mom.waitForSelector(".is-phone .home-grid", { timeout: 20000 }).then(() => true, () => false), hub.log.slice(-800));
    await sleep(1500); await mshot("12-mom");
    check("has folders of their own", await soon(() => fs.existsSync(f("files/mom/Photos"))));
    check("does not see the Terminal", !(await mom.$('[aria-label="Terminal"]')) && !!(await page.$('.dock [aria-label="Terminal"]')));
    check("the owner sees that they joined", await see("Own folders, and the Family folder"));
    await dock("Files"); await byText("Family", ".side-row");
    const asMom = async (script) => { const p = await theirs.newPage(); await p.goto(base + "/icon.svg"); const r = await p.evaluate(`(${raw})(${JSON.stringify(script)})`).catch((e) => ({ error: String(e) })); await p.close(); return r; };
    fs.writeFileSync(D("Documents/private.txt"), "anna only"); own(disk);
    const M = await asMom([["put", "/Family/For everyone.txt", "hello"], ["put", "/Documents/private.txt", "mom only"], ["fs.read", { path: "/../anna/Documents/private.txt" }], ["fs.read", { path: "/Family/../anna/Documents/private.txt" }], ["fs.remove", { path: "/Family" }],
      ["term.open", { cols: 80, rows: 24 }], ["term.list", {}], ["fs.mkdir", { path: "/Family/Trip" }], ["fs.move", { from: "/Family/For everyone.txt", to: "/Family/Trip/For everyone.txt" }], ["put", "/Family/Second.txt", "2"], ["fs.move", { from: "/Family/Second.txt", to: "/Documents/Second.txt" }]]);
    const no = (i) => M[i]?.t === "error" || M[i]?.t === "fs.failed";
    check("the Family folder is shared", fs.existsSync(f("files/.family/Trip/For everyone.txt")) && fs.existsSync(f("files/mom/Documents/Second.txt")) && (await see("Trip")), JSON.stringify(M));
    check("other folders are not", [2, 3, 4].every(no) && text("Documents/private.txt") === "anna only" && fs.readFileSync(f("files/mom/Documents/private.txt"), "utf8") === "mom only", JSON.stringify(M));
    check("the NAS refuses them a terminal", [5, 6].every(no), JSON.stringify(M));
    const api = (p, method, url, body) => p.evaluate(async (m, u, b) => (await fetch(u, { method: m, headers: { "content-type": "application/json" }, body: b && JSON.stringify(b) })).status, method, url, body);
    const id = await page.evaluate(async () => new Promise((r) => { const w = new WebSocket(location.origin.replace("http", "ws") + "/ws/client"); w.onmessage = (e) => { r(JSON.parse(e.data).d.devices[0].id); w.close(); }; }));
    check("only the owner can invite, remove or unpair", (await api(mom, "POST", `/api/v1/nas/${id}/members`, { user: "eve" })) === 404 && (await api(mom, "DELETE", `/api/v1/nas/${id}/members/anna`)) === 404 && (await api(mom, "DELETE", `/api/v1/nas/${id}`)) === 404);
    check("an invitation works once", (await api(page, "POST", "/api/v1/join", { code: link.split("=")[1] })) === 404);
    for (let i = 0; i < 12; i++) await api(page, "POST", `/api/v1/nas/${id}/members`, { user: `a-person-with-a-quite-long-name-${i}` });
    check("many invitations do not harm hub.ini", (await api(page, "POST", `/api/v1/nas/${id}/members`, { user: "last" })) === 200 && !/cannot|error/i.test(hub.log.slice(-600)), hub.log.slice(-600));
    await dock("Settings"); await byText("Users", ".side-row"); await byText("Remove"); await byText("Really remove mom?");
    check("someone removed is out at once", await mom.waitForSelector(".is-phone .home-grid", { hidden: true, timeout: 10000 }).then(() => true, () => false)); await sleep(500); await mshot("13-removed");
    check("their files stay", fs.existsSync(f("files/mom/Documents/private.txt")));
    await theirs.close();
    check("no errors in the page", errors.length === 0, errors.join("\n"));
    await page.close();

    } catch (e) { await shot("failed").catch(() => {}); console.log(errors.join("\n")); throw e; }
    // --- what the app would never send
    fs.writeFileSync(f("outside.txt"), "secret"); fs.symlinkSync(f("outside.txt"), D("Documents/link.txt")); fs.symlinkSync(dir, D("Documents/linkdir"));
    fs.writeFileSync(D("Documents/v.txt"), "old"); own(disk);
    fs.writeFileSync(D("Photos/evil.jpg"), "#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n");
    const p2 = await browser.newPage(); await p2.goto(base + "/icon.svg"); 
    const R = await p2.evaluate(`(${raw})(${JSON.stringify([
      ["fs.read", { path: "/../../outside.txt" }], ["fs.read", { path: "/Documents/../../outside.txt" }], ["fs.read", { path: "/Documents/link.txt" }], ["fs.read", { path: "/Documents/linkdir/outside.txt" }],
      ["put", "/Documents/linkdir/new.txt", "x"], ["put", "/Documents/.yyfs/config", "x"], ["put", "/Documents/link.txt", "through?"], ["fs.move", { from: "/Documents/v.txt", to: "/Documents/linkdir/v.txt" }],
      ["fs.remove", { path: "/" }], ["fs.remove", { path: "/Photos" }], ["fs.move", { from: "/Photos", to: "/Documents/Photos" }], ["fs.read", { path: "/Documents" }], ["fs.read", {}], ["fs.write", { path: "/Documents/huge", bytes: 1e14 }],
      ["put", "/Documents/v.txt", "too much", {}, 3], ["put", "/Documents/empty.txt", ""], ["junk", "{"], ["junk", "[]"], ["junk", '{"t":5}'], ["bin", [1, 2]], ["bin", [255, 255, 255, 255, 1]], ["fs.read", { path: "/Documents/v.txt", offset: -5, length: 1e300 }],
      ["term.resize", { id: 99, cols: -1 }], ["fs.read", { path: "/Photos/evil.jpg", preview: 400 }], ["fs.copy", { from: "/Photos/Trip", to: "/Documents/Trip copy" }], ["fs.remove", { path: "/Documents/Trip copy" }], ["ping", {}],
      ["media.info", { path: "/../../outside.txt" }], ["media.info", { path: "/Photos/evil.jpg" }], ["media.play", { path: "/Documents/link.txt" }], ["media.play", { path: "/Documents" }], ["media.play", {}], ["media.more", { id: 9e9, bytes: -1 }], ["media.play", { path: "/Movies/Tidal.mp4", start: 1e300, height: -7 }], ["media.nonsense", { path: "/Movies/Tidal.mp4" }], ["bt.add", { magnet: "file:///etc/passwd" }], ["bt.add", { path: "/../../outside.txt" }], ["bt.add", { path: "/Documents/v.txt" }], ["bt.add", {}], ["bt.remove", { id: "x" }], ["bt.pause", {}], ["ping", {}],
    ])})`).catch((e) => ({ error: String(e) }));
    const bad = (i) => R[i]?.t === "error" || R[i]?.t === "fs.failed";
    check("nothing leads out of the folder", Array.isArray(R) && [0, 1, 2, 3, 4, 5, 7].every(bad) && fs.readFileSync(f("outside.txt"), "utf8") === "secret" && !fs.existsSync(f("new.txt")), JSON.stringify(R));
    check("the main folders cannot be removed", [8, 9, 10].every(bad) && has("Photos") && has("Documents"));
    check("refuses senseless requests, and goes on", [11, 12, 13, 14, 22].every(bad) && R[15]?.t === "fs.saved" && has("Documents/empty.txt") && text("Documents/v.txt") === "old" && R[21]?.t === "ack" && R[26]?.t === "ack", JSON.stringify(R));
    check("a photo that is a playlist gives nothing away", bad(23), JSON.stringify(R[23]));
    check("refuses senseless film requests", [27, 28, 29, 30, 31, 34].every(bad) && R[32]?.t === "ack" && R[41]?.t === "ack", JSON.stringify(R.slice(27)));
    check("and download requests", [35, 36, 37, 38, 39, 40].every(bad) && R[41]?.t === "ack", JSON.stringify(R.slice(36)));
    check("copies and deletes folders", R[24]?.t === "ack" && R[25]?.t === "ack" && !has("Documents/Trip copy"), JSON.stringify([R[24], R[25]]));
    // --- many files
    fs.mkdirSync(D("Projects/many")); for (let d = 0; d < 200; d++) { fs.mkdirSync(D(`Projects/many/d${d}`)); for (let i = 0; i < 100; i++) fs.writeFileSync(D(`Projects/many/d${d}/f${i}.txt`), ""); } own(D("Projects/many"));
    const p3 = await browser.newPage(); await p3.goto(base + "/icon.svg"); const t0 = Date.now();
    const T = await p3.evaluate(`(${raw})([["fs.tree", {}]])`);
    check("lists 20,000 files quickly", T[0]?.d.bytes > 5e5 && Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
    for (const p of procs) if (p.code === undefined) p.kill("SIGTERM");
    check("stops cleanly", await soon(() => nas.code === 0 && hub.code === 0, 12000), nas.log.slice(-1500));
    check("leaves no program running", await soon(() => spawnSync("pgrep", ["-f", `${dir}/(nas|ffmpeg|tr/)`]).status === 1, 12000), spawnSync("pgrep", ["-fa", dir], { encoding: "utf8" }).stdout);
    const dirty = procs.filter((p) => /Sanitizer|runtime error/.test(p.log));
    check("no memory errors", !dirty.length, dirty.map((p) => p.log.slice(p.log.search(/ERROR|runtime error/)).slice(0, 3000)).join("\n"));
  } finally { await browser.close(); }
}
try { await main(); } catch (e) { failed++; console.log("FAIL", e.stack); for (const p of procs) console.log("--- " + p.spawnargs.slice(-4).join(" ") + "\n" + p.log.slice(-1800)); }
for (const p of procs) if (p.code === undefined) p.kill("SIGKILL");
spawnSync("pkill", ["-KILL", "-f", `${dir}/`]); // what a failed run left behind
fs.rmSync(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
