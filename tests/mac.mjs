// The Mac client against a real hub and NAS, which run in a small Linux VM (tests/vm).  node tests/mac.mjs [build-dir]
// Needs qemu, and build/vm from tests/vm/build.sh. On Linux only the connection is tested.
// FINDER=1 also installs build/yyfs.app and works in the real folder; for test machines only.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const root = path.resolve(import.meta.dirname, ".."), b = (n) => path.resolve(root, process.argv[2] ?? "build", n), mac = process.platform === "darwin";
const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "yyfs-mac-"))), f = (n) => path.join(dir, n), base = "http://localhost:18190";
let passed = 0, failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "\n     " + String(typeof detail === "function" ? detail() : detail).slice(0, 12000)}`); };
const soon = async (fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } } return false; };
const sha = (x) => createHash("sha1").update(x).digest("hex");
/** A shell command on the NAS. */
const nas = (cmd, input) => new Promise((ok, bad) => {
  const s = net.connect(9999, "127.0.0.1"); let out = "";
  s.setTimeout(60000, () => s.destroy(new Error("the NAS shell does not answer")));
  s.on("data", (d) => (out += d)); s.on("error", bad); s.on("close", () => { const i = out.lastIndexOf("\n__end"); if (i < 0) bad(new Error("no answer: " + out)); else ok(out.slice(0, i)); });
  s.write(`exec 2>&1; cd /data/files/anna 2>/dev/null; ${cmd}\nprintf '\\n__end'; exit\n`);
});

const vm = spawn("qemu-system-aarch64", ["-M", "virt", "-cpu", "max,pauth-impdef=on", "-accel", "tcg,thread=multi", "-smp", "2", "-m", "2048", "-display", "none", "-no-reboot", "-serial", "stdio",
  "-kernel", b("vm/linux"), "-initrd", b("vm/nas.gz"), "-append", "rdinit=/yyinit console=ttyAMA0 quiet panic=1", "-device", "virtio-net-pci,netdev=n,romfile=",
  "-netdev", "user,id=n," + ["tcp:127.0.0.1:18190-:18190", "tcp:127.0.0.1:13590-:13590", "udp:127.0.0.1:13590-:13590", "tcp:127.0.0.1:9999-:9999"].map((x) => "hostfwd=" + x).join()]);
let vmlog = ""; for (const s of [vm.stdout, vm.stderr]) s.on("data", (d) => (vmlog += d)); vm.on("error", (e) => (vmlog += e));

let whyNot, drive, waits = [], dlog = "";
const startDrive = () => {
  drive = spawn(b("drive"), [], { env: { ...process.env, YYFS_DIR: dir } }); waits = [];
  drive.stderr.on("data", (d) => (dlog += d)); drive.on("exit", (c, s) => { dlog += `\ndrive ended: ${c ?? s}\n`; for (const w of waits.splice(0)) w({ error: "ended" }); drive.over = true; });
  createInterface({ input: drive.stdout }).on("line", (l) => waits.shift()?.(JSON.parse(l)));
};
const ask = (c) => drive.over ? Promise.resolve({ error: "ended" }) : new Promise((r) => { waits.push(r); drive.stdin.write(JSON.stringify(c) + "\n"); });
const status = async () => { try { return JSON.parse((await ask({ do: "status" })).text); } catch { return {}; } };
const idle = async (ms = 60000) => (await sleep(1200), soon(async () => { const s = await status(); return s.in_step && !s.waiting && !s.changes; }, ms));
const local = (n, data) => { fs.writeFileSync(f(n), data); return f(n); };
const show = (x) => JSON.stringify(x);

async function extension() {
  startDrive();
  const names = async (p) => ((await ask({ do: "ls", path: p })).items ?? []).map((i) => i.name), nasSha = async (p) => (await nas(`sha1sum < '${p}'`)).slice(0, 40);
  const top = await names("/");
  check("shows the folders, without the trash", top.includes("Documents") && top.includes("Family") && !top.includes(".Trash"), () => show(top) + dlog.slice(-2500));
  // --- there and back
  await ask({ do: "place" });
  const a = await ask({ do: "make", path: "/Documents/a.txt", file: local("s", "hello\n") });
  check("a new file arrives on the NAS", a.id && (await soon(async () => (await nas("cat Documents/a.txt")) === "hello\n")), () => show(a) + dlog.slice(-1500));
  const x = await ask({ do: "make", path: "/Projects/run.sh", file: local("s", "#!/bin/sh\n"), exec: true });
  check("programs stay programs", x.exec && (await soon(async () => (await nas("[ -x Projects/run.sh ] && echo yes")).includes("yes"))), show(x));
  await idle(); const c0 = await ask({ do: "changes" });
  check("the system is told when the NAS has it", c0.items?.some((i) => i.id === a.id && i.sent), show(c0));
  await nas("echo there > Documents/there.txt");
  const c1 = await soon(async () => { const c = await ask({ do: "changes" }); return c.items?.find((i) => i.name === "there.txt"); });
  check("a new file on the NAS is reported", c1, dlog.slice(-800));
  const g1 = await ask({ do: "get", path: "/Documents/there.txt", file: f("g") }); check("and read", !g1.error && fs.readFileSync(f("g"), "utf8") === "there\n", show(g1));
  await nas("echo second > Documents/there.txt; rm Projects/run.sh");
  const gone = []; const c2 = await soon(async () => { const c = await ask({ do: "changes" }); gone.push(...(c.gone ?? [])); return gone.includes(x.id) && (await ask({ do: "stat", path: "/Documents/there.txt" })).size === 7; });
  check("changes and removals there are reported", c2, () => show(gone) + dlog.slice(-800));
  // --- saving
  const t = new Date("2021-01-01T10:20:30Z"); local("s", "hello again\n"); fs.utimesSync(f("s"), t, t);
  const s1 = await ask({ do: "save", path: "/Documents/a.txt", file: f("s") }); await idle();
  check("saving keeps the id and the date", s1.id === a.id && s1.mtime === t.getTime() && (await nas("cat Documents/a.txt; date -u -r Documents/a.txt +%F")) === "hello again\n2021-01-01\n", () => show(s1));
  await nas("echo changed on the NAS > Documents/a.txt"); await soon(async () => (await ask({ do: "stat", path: "/Documents/a.txt" })).size === 19);
  const s2 = await ask({ do: "save", path: "/Documents/a.txt", file: local("s", "changed on the Mac\nat the same time\n") }); await idle();
  const both = (await nas("ls Documents; cat Documents/a.txt; cat Documents/a*conflict*"));
  check("both versions of a file changed twice are kept", /conflict/.test(both) && both.includes("changed on the NAS\n") && both.includes("changed on the Mac\nat the same time\n"), () => show(s2) + both + dlog.slice(-800));
  const docs = await names("/Documents"); check("and both are shown", docs.includes("a.txt") && docs.some((n) => n.includes("conflict")), show(docs));
  const twice = await ask({ do: "make", path: "/Documents/a.txt", file: f("s") }); check("a new file does not replace another one", /NSFileProviderErrorDomain|FileProvider/.test(twice.error), show(twice));
  // --- moving and removing
  const d = await ask({ do: "mkdir", path: "/Projects/one" }); await ask({ do: "make", path: "/Projects/one/f", file: local("s", "f") }); await idle();
  const m = await ask({ do: "move", path: "/Projects/one", to: "/Documents/two" }); await idle();
  check("a moved folder is the same folder", m.id === d.id && (await nas("cat Documents/two/f; ls Projects")) === "f", () => show(m));
  const full = await ask({ do: "rm", path: "/Documents/two" }); check("a folder with files is not removed by accident", full.error && (await names("/Documents")).includes("two"), show(full));
  const tr = await ask({ do: "trash", path: "/Documents/two" }), tl = await ask({ do: "trashed" }); await idle();
  check("the trash", tr.id === d.id && tr.up === "NSFileProviderTrashContainerItemIdentifier" && tl.items?.[0]?.name === "two" && (await nas("cat .Trash/two/f")) === "f", () => show([tr, tl]));
  await ask({ do: "mkdir", path: "/Projects/del" }); for (const n of ["x", "y"]) await ask({ do: "make", path: "/Projects/del/" + n, file: f("s") }); await idle();
  const rm = await ask({ do: "rm", path: "/Projects/del", all: true }); await idle(); check("a folder is removed with everything in it", !rm.error && !(await nas("ls Projects")).includes("del"), show(rm));
  await ask({ do: "get", path: "/Documents/there.txt", file: f("g") }); await nas("echo the third version > Documents/there.txt"); await soon(async () => (await ask({ do: "stat", path: "/Documents/there.txt" })).size === 18);
  const rej = await ask({ do: "rm", path: "/Documents/there.txt" }); check("what changed on the NAS is not removed", rej.error && (await nas("cat Documents/there.txt")).includes("third"), show(rej));
  const fix = await ask({ do: "move", path: "/Photos", to: "/Pics" }); check("the system folders stay", fix.error && (await names("/")).includes("Photos"), show(fix));
  const ds = await ask({ do: "make", path: "/Documents/.DS_Store", file: f("s") }), nm = await ask({ do: "mkdir", path: "/Projects/node_modules" }), ln = await ask({ do: "make", path: "/Documents/l", link: true, file: f("s") });
  check(".DS_Store, node_modules and links stay on the Mac", [ds, nm, ln].every((r) => r.error) && !(await nas("ls -a Documents Projects")).match(/DS_Store|node_modules/), show([ds, nm, ln]));
  const nfd = await ask({ do: "make", path: "/Documents/u\u0308ber.txt", file: f("s") }); await idle(); check("accents are written as everywhere else", nfd.name === "\u00fcber.txt" && (await nas("echo Documents/*")).includes("\u00fcber.txt"), show(nfd));
  // --- large files
  const big = randomBytes(30e6); await ask({ do: "make", path: "/Movies/big.bin", file: local("big", big) }); await idle(180000);
  check("a large file arrives", (await nasSha("Movies/big.bin")) === sha(big), dlog.slice(-600));
  big.write("a small change", 9e6); await ask({ do: "save", path: "/Movies/big.bin", file: local("big", big) }); await idle(180000);
  const sent = +(/sent (\d+) of/.exec(dlog.split("\n").filter((l) => l.includes("big.bin: sent")).at(-1)) ?? [])[1];
  check("a small change sends little", (await nasSha("Movies/big.bin")) === sha(big) && sent < 1.5e6, `${sent} bytes`);
  await nas("head -c 5000000 /dev/urandom > Movies/other.bin"); await soon(async () => (await ask({ do: "stat", path: "/Movies/other.bin" })).size === 5e6);
  await ask({ do: "get", path: "/Movies/other.bin", file: f("g") }); check("and comes back whole", sha(fs.readFileSync(f("g"))) === (await nasSha("Movies/other.bin")));
  // --- offline, restarts
  await nas("echo cold > Documents/cold.txt"); await soon(async () => (await ask({ do: "stat", path: "/Documents/cold.txt" })).size === 5);
  await nas("rm /data/run; killall yyfsd"); if (!(await soon(async () => (await status()).online === false, 60000))) throw new Error("still online");
  const off = await ask({ do: "make", path: "/Documents/offline.txt", file: local("s", "offline\n") }); check("goes on working without the NAS", off.id && !off.sent, show(off));
  const cold = await ask({ do: "get", path: "/Documents/cold.txt", file: f("g") }); check("a file that is not here gives an error macOS tries again", cold.error?.endsWith("-1004"), show(cold));
  const place = (await ask({ do: "changes" })).error ?? (await ask({ do: "place" })).at; await sleep(6000);
  await ask({ do: "stop" }); drive.kill(); await soon(() => drive.over); await nas("touch /data/run"); startDrive();
  const again = await ask({ do: "stat", path: "/Documents/offline.txt" }); check("after a restart everything is still there, with the same ids", again.id === off.id, show([off, again]));
  await ask({ do: "place", at: place }); const c3 = await ask({ do: "changes" }); check("and the history goes on", !c3.error, show(c3));
  await idle(); check("what was done offline arrives", (await nas("cat Documents/offline.txt")) === "offline\n", dlog.slice(-800));
  drive.kill("SIGKILL"); await soon(() => drive.over); startDrive(); const crash = await ask({ do: "stat", path: "/Documents/offline.txt" }); check("and after a crash", crash.id === off.id, show(crash));
  await nas("mkdir Projects/many; cd Projects/many; for i in $(seq 1500); do echo $i > $i; done"); check("1,500 files from the NAS", await soon(async () => (await names("/Projects/many")).length === 1500, 60000));
  const all = (await ask({ do: "all" })).items ?? []; check("the list of everything comes in parts, each once", all.length > 1510 && new Set(all.map((i) => i.id)).size === all.length, all.length);
  await ask({ do: "stop" }); drive.kill(); check("no crashes or memory errors", !/Sanitizer|Fatal error|ended: SIG(SEGV|ABRT|BUS|ILL|TRAP)/.test(dlog), () => dlog.slice(-2500));
}

async function finder() { // the real thing: macOS runs the extension
  const app = "/Applications/yyfs.app", yyfs = app + "/Contents/MacOS/yyfs", run = (cmd, args, o = {}) => { const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 90000, ...o }); return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") }; };
  fs.rmSync(app, { recursive: true, force: true }); execFileSync("ditto", [b("yyfs.app"), app]);
  run("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-f", "-R", app]); run("pluginkit", ["-a", app + "/Contents/PlugIns/yyfsFiles.appex"]);
  check("macOS knows the extension", await soon(() => run("pluginkit", ["-m", "-A", "-i", "app.yyfs.files"]).out.includes("app.yyfs.files")), () => run("pluginkit", ["-m", "-A", "-v", "-p", "com.apple.fileprovider-nonui"]).out);
  // the test Macs have macOS's protection off, people's Macs do not: nothing may need an Apple developer certificate
  const ent = [app, app + "/Contents/PlugIns/yyfsFiles.appex"].map((x) => run("codesign", ["-d", "--entitlements", "-", "--xml", x]).out).join();
  check("needs no Apple developer certificate", ent.includes("app-sandbox") && !/application-groups|com\.apple\.developer/.test(ent), ent);
  const l = run(yyfs, ["login", base, "anna"], { input: "a long password\n" }); check("the app logs in", l.code === 0, l.out);
  const s = run(yyfs, ["show"]), at0 = s.out.trim().split("\n").at(-1); let at = at0; check("the folder is there", s.code === 0 && fs.existsSync(at), s.out);
  const why = () => { let e = ""; try { e = fs.readdirSync(at).join(); } catch (x) { e = String(x); }
    return `${at}: ${e}\n` + run("ls", ["-la", at]).out + run(yyfs, ["status"]).out + run("sh", ["-c", `d=$('${yyfs}' dir); ls -laR "$d" | head -40; grep -v session "$d/client.ini"; ls -t ~/Library/Logs/DiagnosticReports | head -5`]).out
      + run("log", ["show", "--info", "--last", "3m", "--style", "compact", "--predicate", 'process == "yyfsFiles" AND NOT subsystem BEGINSWITH "com.apple.containermanager" AND NOT subsystem BEGINSWITH "com.apple.runningboard"']).out.split("\n").slice(0, 40).map((x) => x.slice(0, 260)).join("\n")
      + "\n" + run("log", ["show", "--last", "3m", "--style", "compact", "--predicate", 'process == "fileproviderd" AND eventMessage CONTAINS "yyfs" AND eventMessage CONTAINS "rror"']).out.split("\n").slice(-12).map((x) => x.slice(0, 330)).join("\n"); };
  whyNot = why; if (s.code !== 0) return console.log(why());
  // a person turns it on in System Settings, once
const on = (ms) => soon(() => run(yyfs, ["enabled"]).code === 0, ms);
  if (!(await on(2000))) {
    const again = () => { run(yyfs, ["hide"]); run("pluginkit", ["-e", "use", "-i", "app.yyfs.files"]); run("killall", ["fileproviderd"]); };
    again(); run(yyfs, ["show"]);
    if (!(await on(5000))) { // the same switch, where macOS keeps it
      run("python3", ["-c", `import os,plistlib,subprocess
p=os.path.expanduser("~/Library/Application Support/FileProvider/app.yyfs.files/Domains.plist")
d=plistlib.load(open(p,"rb"))
for v in d.values():
  if isinstance(v,dict) and "Enabled" in v: v["Enabled"]=True
subprocess.run(["killall","-STOP","fileproviderd"])
plistlib.dump(d,open(p,"wb"))
subprocess.run(["killall","-KILL","fileproviderd"])`]);
    }
    check("sync can be turned on", await on(15000), () => run(yyfs, ["enabled"]).out + run("log", ["show", "--last", "2m", "--style", "compact", "--predicate", '(process == "fileproviderd" AND eventMessage CONTAINS[c] "enabl") OR (process == "amfid") OR (process == "kernel" AND eventMessage CONTAINS "AMFI")']).out.slice(0, 2500));
  }
  spawnSync("open", [app]); check("the menu bar app runs", await soon(() => run("pgrep", ["-x", "yyfs"]).code === 0), why); // it wakes the extension when macOS has ended it
  const p = (x) => path.join(at, x), sh = (c) => run("sh", ["-c", c], { cwd: at });
  // macOS may still be starting its service again after the switch above: ask until it answers
  let again; await soon(() => (again = run(yyfs, ["show"])).code === 0, 30000); if (again.code === 0) at = again.out.trim().split("\n").at(-1); const up = await soon(() => fs.readdirSync(at).includes("Documents"), 60000); check("and shows what is on the NAS", up, why); if (!up) return;
  check("~/yyfs leads there", fs.realpathSync(homedir() + "/yyfs") === fs.realpathSync(at));
  fs.writeFileSync(p("Documents/finder.txt"), "written in the folder\n"); check("a file written there arrives", await soon(async () => (await nas("cat Documents/finder.txt")) === "written in the folder\n", 60000), why);
  await nas("mkdir -p Documents/deep; echo from the NAS > Documents/deep/nas.txt"); check("and one from the NAS can be read", await soon(() => fs.readFileSync(p("Documents/deep/nas.txt"), "utf8") === "from the NAS\n", 60000), why);
  await nas("echo a newer version > Documents/deep/nas.txt"); check("also when it changes", await soon(() => fs.readFileSync(p("Documents/deep/nas.txt"), "utf8") === "a newer version\n", 60000), why);
  fs.renameSync(p("Documents/finder.txt"), p("Projects/moved.txt")); fs.appendFileSync(p("Projects/moved.txt"), "more\n"); check("moved and changed", await soon(async () => (await nas("cat Projects/moved.txt; ls Documents")).startsWith("written in the folder\nmore\n"), 60000) && !(await nas("ls Documents")).includes("finder"), why);
  const g = sh("cd Projects && git init -q r && cd r && for i in $(seq 40); do echo $i > f$i; done && git add . && git -c user.name=t -c user.email=t@example.com commit -qm one && git status --short && git log --oneline | wc -l"); check("git works in it", g.out.trim() === "1", g.out);
  check("and the NAS gets all of it", await soon(async () => (await nas("ls Projects/r | wc -l; ls Projects/r/.git/refs/heads")).match(/^40\n(main|master)/), 90000), why);
  fs.rmSync(p("Projects/moved.txt")); check("a removed file goes there too", await soon(async () => !(await nas("ls Projects")).includes("moved"), 60000), why);
  const big = randomBytes(20e6); fs.writeFileSync(p("Movies/finder.bin"), big); check("a large file", await soon(async () => (await nas("sha1sum < Movies/finder.bin")).startsWith(sha(big)), 120000), why);
  await nas("rm Documents/deep/nas.txt"); check("a file removed on the NAS disappears", await soon(() => !fs.existsSync(p("Documents/deep/nas.txt")), 60000), why);
  // the web desktop in a window of the app
  const pics = path.resolve(root, "out-ci"); fs.mkdirSync(pics, { recursive: true }); const lk = run(yyfs, ["look", pics], { timeout: 240000 }); let L = {}; try { L = JSON.parse(lk.out.trim().split("\n").at(-1)); } catch { /* below */ }
  console.log("     " + JSON.stringify(L)); const wy = () => `${lk.code} ${lk.out.slice(-3000)}`;
  check("the desktop opens in the app, already signed in", L.opens && L.desktop, wy); check("downloads go to the Downloads folder", L.download, wy); check("signing out there is noticed, and nothing else is", L.calm && L.signedOut && L.closed, wy);
  check("the menu bar app is still running", run("pgrep", ["-x", "yyfs"]).code === 0, () => run("sh", ["-c", "ls -t ~/Library/Logs/DiagnosticReports | head"]).out); spawnSync("killall", ["yyfs"]); const h = run(yyfs, ["hide"]); check("logging out takes the folder away", h.code === 0 && (await soon(() => !fs.existsSync(p("Documents")))), h.out);
}

try {
  if (!(await soon(() => /test NAS is up/.test(vmlog), 240000))) throw new Error("the VM does not start\n" + vmlog.slice(-3000));
  if (!(await soon(async () => /Saved anna/.test(await nas("cat /data/key"))))) throw new Error(await nas("cat /data/key"));
  const cli = (...a) => { const r = spawnSync(b("yyfs-cli"), ["-c", f("client.ini"), ...a], { encoding: "utf8", timeout: 100000, input: "a long password\n" }); return r.stdout + r.stderr; };
  check("logs in", await soon(() => cli("login", base, "anna").includes("Logged in"), 5000), () => cli("login", base, "anna"));
  const code = /yyfsd pair (\S+) (\S+)/.exec(cli("code", "home")), paired = await nas(`/yyfsd -c /data/nas.ini pair ${code[1]} ${code[2]} && touch /data/run`);
  const id = /\((\w+)\)/.exec(paired)?.[1]; check("the NAS is paired", id, paired); await soon(async () => /online/.test(await nas("cat /data/hub.log")));
  for (const [name, args, want] of [["finds a direct way", [], /path direct/], ["TURN over UDP", ["--relay", "--turn", "turn:localhost:13590?transport=udp"], /relay\/udp/], ["TURN over TCP", ["--relay", "--turn", "turn:localhost:13590?transport=tcp"], /relay\/tcp/]]) {
    const o = cli("test", id, ...args, "--bytes", "5000000"); check("connects: " + name, want.test(o) && /speed/.test(o), o); console.log("     " + (/speed.*/.exec(o)?.[0] ?? ""));
  }
  if (mac) try { await extension(); } catch (e) { failed++; console.log("FAIL", e.stack, dlog.slice(-1500)); drive?.kill("SIGKILL"); }
  if (mac && process.env.FINDER) { dlog = ""; await finder(); }
} catch (e) { failed++; console.log("FAIL", e.stack); console.log(dlog.slice(-3000)); if (whyNot) console.log(whyNot()); console.log(await nas("tail -20 /data/hub.log /data/nas.log").catch(() => vmlog.slice(-1500))); }
if (mac) console.log(await nas("tail -12 /data/hub.log").catch(() => "")); drive?.kill("SIGKILL"); vm.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
