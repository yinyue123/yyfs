// The Linux app against a real hub and NAS.  node tests/mount.mjs [build-dir]
// BIG=1 adds a file of 1.2 GB. Needs build/yyfs (libfuse3-dev), /dev/fuse, and root (everything runs as "nobody").
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, ".."), dir = fs.mkdtempSync(path.join(tmpdir(), "yyfs-mount-")), f = (n) => path.join(dir, n), base = "http://localhost:18190";
fs.chmodSync(dir, 0o755);
for (const b of ["yyfs-hub", "yyfsd", "yyfs-cli", "yyfs"]) fs.copyFileSync(path.resolve(root, process.argv[2] ?? "build", b), f(b));
const procs = []; let passed = 0, failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "\n     " + String(typeof detail === "function" ? detail() : detail).slice(0, 2500)}`); };
const soon = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } } return false; };
const NOBODY = ["setpriv", ["--reuid=65534", "--regid=65534", "--clear-groups", "env", `HOME=${dir}/home`]];
const start = (name, args, user = true) => { const p = user ? spawn(NOBODY[0], [...NOBODY[1], f(name), ...args]) : spawn(f(name), args); p.log = ""; p.stdout.on("data", (d) => (p.log += d)); p.stderr.on("data", (d) => (p.log += d)); p.on("exit", (c, s) => { p.code = c ?? s; }); procs.push(p); return p; };
const as = (cmd, args, o = {}) => { const r = spawnSync(NOBODY[0], [...NOBODY[1], cmd, ...args], { encoding: "utf8", ...o }); return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") }; };
const sh = (script) => as("sh", ["-c", script], { cwd: dir });
const totp = (secret) => {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join(""), key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))), m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(m).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const sum = (b) => createHash("sha1").update(b).digest("hex"), sumf = (p) => sh(`sha1sum < '${p}'`).out.slice(0, 40);

async function main() {
  for (const d of ["home", "nas", "files", "m"]) fs.mkdirSync(f(d));
  fs.writeFileSync(f("hub.ini"), `[server]\nhost = localhost\nstate_dir = ${f("hub")}\n[http]\nlisten = 127.0.0.1:18190\n[turn]\nlisten = 0.0.0.0:13590\npublic_ip = 127.0.0.1\nallow_private_peers = yes\n`);
  const secret = /^ {2}([A-Z2-7]{32})$/m.exec(spawnSync(f("yyfs-hub"), ["-c", f("hub.ini"), "adduser", "anna"], { input: "a long password\n", encoding: "utf8" }).stdout)[1];
  let hub = start("yyfs-hub", ["-c", f("hub.ini"), "-v"], false); await soon(() => /yyfs-hub .*NAS/.test(hub.log));
  fs.writeFileSync(f("nas.ini"), `[nas]\nstate_dir = ${f("nas")}\n[files]\nroot = ${f("files")}\n`);
  spawnSync("chown", ["-R", "65534:65534", ...["home", "nas", "files", "m", "nas.ini"].map(f)]);
  const conf = f("home/client.ini");
  const l = as(f("yyfs"), ["-c", conf, "login", base, "anna"], { input: `a long password\n${totp(secret)}\n` }); if (l.code) throw new Error(l.out);
  const code = /yyfsd pair (\S+) (\S+)/.exec(as(f("yyfs-cli"), ["-c", conf, "code", "home"]).out);
  fs.chownSync(dir, 65534, 65534); const pr = as(f("yyfsd"), ["-c", f("nas.ini"), "pair", code[1], code[2]]); if (pr.code) throw new Error(pr.out);
  fs.appendFileSync(conf, "[cache]\nmin_free_mb = 50\n");
  const setCache = (o) => fs.writeFileSync(conf, fs.readFileSync(conf, "utf8").replace(/\[cache\]\n[^[]*/, `[cache]\nmin_free_mb = 50\n${o}\n`));
  let nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]); await soon(() => /online/.test(hub.log));
  const D = (p) => f("files/anna/" + p), M = (p) => f("m/" + p), state = f("home/.local/share/yyfs/anna@localhost_18190");
  const text = (p) => fs.readFileSync(p, "utf8"), put = (p, t) => { fs.writeFileSync(p, t); fs.chownSync(p, 65534, 65534); };
  let app; const mounted = () => /yyfs/.test(spawnSync("findmnt", ["-n", f("m")], { encoding: "utf8" }).stdout);
  const mount = async () => { app = start("yyfs", ["-c", conf, "-v", "mount", f("m")]); if (!(await soon(mounted, 20000))) throw new Error("no mount\n" + app.log + nas.log); };
  const status = () => { const r = as(f("yyfs"), ["-c", conf, "status", "--json"]).out; try { return JSON.parse(r); } catch { console.log("     strange status: " + r.slice(0, 300)); return {}; } };
  const offline = async () => { nas.kill("SIGKILL"); if (!(await soon(() => status().online === false, 60000))) throw new Error("still online"); };
  const idle = async (ms = 30000) => (await sleep(700), soon(() => { const s = status(); return s.in_step && !s.waiting && !s.changes; }, ms));
  const unmount = async () => { app.kill("SIGTERM"); return soon(() => app.code !== undefined, 10000); };
  const crash = async () => { app.kill("SIGKILL"); spawnSync("pkill", ["-KILL", "-f", `${f("yyfs")} -c ${conf} -v mount`]); await soon(() => app.code !== undefined); spawnSync("fusermount3", ["-uz", f("m")]); };

  await mount(); await soon(() => fs.existsSync(D("Documents")));
  // --- there and back
  check("shows the folders", sh("ls m").out.includes("Documents") && sh("ls m").out.includes("Family"), sh("ls -la m").out);
  sh("echo hello > m/Documents/a.txt; mkdir -p m/Projects/x/y; printf '#!/bin/sh\\necho runs\\n' > m/Projects/x/run.sh; chmod +x m/Projects/x/run.sh");
  check("what is written here arrives there", await soon(() => text(D("Documents/a.txt")) === "hello\n" && fs.existsSync(D("Projects/x/y"))), () => app.log + sh("ls -laR m/Projects").out);
  check("programs stay programs", (await soon(() => fs.statSync(D("Projects/x/run.sh")).mode & 0o100)) && sh("m/Projects/x/run.sh").out === "runs\n", () => sh("ls -l m/Projects/x").out);
  put(D("Documents/there.txt"), "from the other side\n");
  check("and what is written there appears here", await soon(() => sh("cat m/Documents/there.txt").out === "from the other side\n"));
  put(D("Documents/there.txt"), "a second time\n");
  check("also when it changes", await soon(() => sh("cat m/Documents/there.txt").out === "a second time\n"));
  sh("touch -d '2020-02-03 04:05:06' m/Documents/there.txt; echo x > m/Documents/dated; touch -d '2021-01-01' m/Documents/dated"); await idle();
  check("dates are kept", fs.statSync(D("Documents/there.txt")).mtimeMs === new Date("2020-02-03T04:05:06").getTime() && fs.statSync(D("Documents/dated")).mtimeMs === new Date("2021-01-01T00:00:00").getTime());
  sh("mv m/Projects/x m/Projects/z; rm m/Documents/dated; mv m/Documents/a.txt m/Projects/z/b.txt"); await idle();
  check("moves and removes", text(D("Projects/z/b.txt")) === "hello\n" && fs.existsSync(D("Projects/z/y")) && !fs.existsSync(D("Projects/x")) && !fs.existsSync(D("Documents/dated")) && !fs.existsSync(D("Documents/a.txt")), () => sh("ls -R files/anna").out + app.log.slice(-800));
  // the way editors save: a new file is moved over the old one
  sh("echo one > m/Documents/e.txt"); await idle(); sh("echo two > m/Documents/.e.swp; mv m/Documents/.e.swp m/Documents/e.txt; mv m/Documents/e.txt m/Documents/e.txt~; echo three > m/Documents/e.txt; rm m/Documents/e.txt~"); await idle();
  check("saving like editors do leaves one file", text(D("Documents/e.txt")) === "three\n" && fs.readdirSync(D("Documents")).filter((n) => n.startsWith("e.txt") || n.includes(".swp")).join() === "e.txt", () => fs.readdirSync(D("Documents")) + "\n" + sh("cat files/anna/Documents/e.txt; echo; cat m/Documents/e.txt; ls -l --full-time files/anna/Documents m/Documents").out + app.log.slice(-900));
  check("the system folders stay", sh("mv m/Photos m/Pics").code !== 0 && sh("rmdir m/Photos").code !== 0 && fs.existsSync(D("Photos")));
  check("no links out of the folder", sh("ln -s /etc/passwd m/Documents/l").code !== 0 && !fs.existsSync(D("Documents/l")));
  sh("mkdir -p m/Projects/z/node_modules/pkg; echo big > m/Projects/z/node_modules/pkg/i.js; ln -s pkg m/Projects/z/node_modules/link; echo d > m/Documents/.DS_Store"); await idle();
  check("node_modules and .DS_Store stay on this computer", sh("cat m/Projects/z/node_modules/link/i.js").out === "big\n" && sh("ls -a m/Documents m/Projects/z").out.includes(".DS_Store") && !fs.existsSync(D("Projects/z/node_modules")) && !fs.existsSync(D("Documents/.DS_Store")), () => sh("ls -laR m/Projects/z").out);
  sh("mv m/Projects/z m/Projects/w"); check("and move with their folder", sh("cat m/Projects/w/node_modules/pkg/i.js").out === "big\n");
  check("a folder with everything in it can be removed", sh("rm -r m/Projects/w").code === 0 && (await idle()) && !fs.existsSync(D("Projects/w")), () => sh("ls -laR m/Projects").out);
  const git = sh("cd m/Projects && git init -q r && cd r && for i in $(seq 60); do echo $i > f$i; done && git add . && git -c user.name=t -c user.email=t@example.com commit -qm one && git mv f1 g1 && git -c user.name=t -c user.email=t@example.com commit -qm two && git gc -q && git fsck 2>&1 && git status --short && git log --oneline | wc -l");
  check("git works in it", git.out.trim().endsWith("2") && !/error|fatal/.test(git.out), git.out); await idle(60000);
  check("and the NAS has a sound copy", !/error|fatal|missing/.test(as("git", ["-C", D("Projects/r"), "fsck"]).out) && as("git", ["-C", D("Projects/r"), "status", "--short"]).out === "", () => as("git", ["-C", D("Projects/r"), "fsck"]).out + as("git", ["-C", D("Projects/r"), "status", "--short"]).out + app.log.slice(-1000));

  // --- only what differs
  const big = randomBytes(40e6); fs.writeFileSync(f("home/big"), big); fs.chmodSync(f("home/big"), 0o644);
  sh("cp home/big m/Movies/big.bin"); await idle();
  check("a large file arrives", sumf(D("Movies/big.bin")) === sum(big));
  const sent = () => +(/sent (\d+)/.exec(app.log.split("\n").filter((x) => x.includes("sent ")).at(-1)) ?? [])[1], got = () => +(/got (\d+)/.exec(app.log.split("\n").filter((x) => x.includes("got ")).at(-1)) ?? [])[1];
  sh("printf 'inserted in the middle' > home/ins; (head -c 20000000 home/big; cat home/ins; tail -c +20000001 home/big) > home/big2; cat home/big2 > m/Movies/big.bin"); await idle(); const big2 = fs.readFileSync(f("home/big2"));
  check("a small change sends little", sumf(D("Movies/big.bin")) === sum(big2) && sent() < 1.5e6, () => `${sent()} bytes sent ` + app.log.slice(-600));
  sh("printf ZZZZ | dd of=files/anna/Movies/big.bin bs=1 seek=5000000 conv=notrunc 2>/dev/null"); await soon(() => status().in_step && sumf(M("Movies/big.bin")) === sumf(D("Movies/big.bin")));
  await sleep(200); // so that its log arrives here
  check("and fetches little", sumf(M("Movies/big.bin")) === sumf(D("Movies/big.bin")) && got() < 1.5e6, () => `${got()} bytes ` + sh("ls -l --full-time m/Movies files/anna/Movies; sha1sum m/Movies/big.bin files/anna/Movies/big.bin").out + app.log.slice(-500));

  // --- offline
  await offline();
  const t0 = Date.now(); sh("echo offline >> m/Documents/e.txt; mkdir m/Documents/new; echo n > m/Documents/new/n.txt; mv m/Documents/new m/Documents/newer; rm m/Documents/there.txt; mv m/Movies/big.bin m/Movies/moved.bin");
  check("goes on working without the NAS", Date.now() - t0 < 3000 && sh("cat m/Documents/e.txt m/Documents/newer/n.txt").out === "three\noffline\nn\n" && sumf(M("Movies/moved.bin")).length === 40, `${Date.now() - t0} ms`);
  await sleep(700);
  check("and says so", as(f("yyfs"), ["-c", conf, "status"]).out.includes("not connected") && status().waiting === 2, () => JSON.stringify(status()));
  put(D("Documents/e.txt"), "changed on the NAS meanwhile\n");
  await crash(); await mount();
  check("nothing is lost when the app crashes", sh("cat m/Documents/e.txt m/Documents/newer/n.txt").out === "three\noffline\nn\n" && !fs.existsSync(M("Documents/there.txt")), () => sh("ls -laR m/Documents; cat m/Documents/*").out + app.log.slice(-800));
  nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]); await idle(60000);
  const both = fs.readdirSync(D("Documents")).filter((n) => n.startsWith("e (conflict"));
  check("everything arrives later, in order", text(D("Documents/newer/n.txt")) === "n\n" && !fs.existsSync(D("Documents/new")) && !fs.existsSync(D("Documents/there.txt")) && fs.existsSync(D("Movies/moved.bin")) && !fs.existsSync(D("Movies/big.bin")), () => sh("ls -R files/anna/Documents files/anna/Movies").out + app.log.slice(-1500));
  check("both versions of a file changed twice are kept", both.length === 1 && text(D("Documents/" + both[0])) === "three\noffline\n" && text(D("Documents/e.txt")) === "changed on the NAS meanwhile\n" && (await soon(() => sh("cat m/Documents/e.txt").out === "changed on the NAS meanwhile\n")), () => fs.readdirSync(D("Documents")) + "\n" + sh("cat m/Documents/e.txt").out + app.log.slice(-800));

  // --- cut in the middle of an upload
  const huge = randomBytes(200e6); fs.writeFileSync(f("home/huge"), huge); fs.chmodSync(f("home/huge"), 0o644);
  sh("cp home/huge m/Movies/huge.bin"); await soon(() => (status().moving ?? []).some((x) => x.up && x.done > 20e6), 30000);
  nas.kill("SIGKILL"); await sleep(300);
  check("half an upload is not visible", !fs.existsSync(D("Movies/huge.bin")), "it finished too early for this test");
  const before = Math.max(0, ...fs.readdirSync(D("Movies/.yyfs/tmp")).map((n) => fs.statSync(D("Movies/.yyfs/tmp/" + n)).size));
  nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]); await idle(90000);
  check("it goes on where it stopped", sumf(D("Movies/huge.bin")) === sum(huge) && before === 200e6 && sent() < 190e6, () => `${sent()} sent, ${before}` + app.log.slice(-600));
  // changed while it is being sent
  sh("cp home/huge m/Movies/hot.bin; for i in 1 2 3 4 5 6 7 8; do printf $i$i$i$i | dd of=m/Movies/hot.bin bs=1 seek=${i}0000000 conv=notrunc 2>/dev/null; sleep 0.4; done"); await idle(60000);
  check("a file that changes while it is sent arrives whole", sumf(D("Movies/hot.bin")) === sumf(M("Movies/hot.bin")));

  // --- the cache
  sh("rm m/Movies/hot.bin m/Movies/moved.bin"); await idle(); await unmount(); check("stops cleanly", app.code === 0 && !mounted(), () => app.code + app.log.slice(-1500));
  setCache("size_mb = 30"); await mount(); await idle();
  const cached = () => +sh(`du -sm '${state}/files' | cut -f1`).out;
  for (let i = 0; i < 6; i++) { fs.writeFileSync(D(`Photos/p${i}`), randomBytes(12e6)); fs.chownSync(D(`Photos/p${i}`), 65534, 65534); }
  await soon(() => fs.existsSync(M("Photos/p5"))); for (let i = 0; i < 6; i++) { sumf(M(`Photos/p${i}`)); await sleep(1100); }
  check("copies are removed when there are too many", (await soon(() => cached() <= 31, 12000)) && sumf(M("Photos/p0")) === sumf(D("Photos/p0")), () => cached() + " MB");
  check("a file larger than the cache works, and stays while it is the last one", sumf(M("Movies/huge.bin")) === sum(huge) && (await sleep(6000), cached() >= 190), () => cached() + " MB");
  sumf(M("Photos/p1")); check("until another one is opened", await soon(() => cached() <= 31, 12000), () => cached() + " MB");
  put(D("Photos/new"), randomBytes(3e6)); await soon(() => fs.existsSync(M("Photos/new")));
  await offline();
  sh("cp home/big m/Documents/unsent.bin; cat m/Photos/p1 > /dev/null"); await sleep(6000);
  check("what the NAS does not have yet is never removed", sumf(M("Documents/unsent.bin")) === sum(big) && cached() >= 38, () => cached() + " MB");
  const t1 = Date.now(), cold = sh("cat m/Photos/new > /dev/null"); check("a file that is not here gives an error, not a wait for ever", cold.code !== 0 && Date.now() - t1 < 14000 && fs.existsSync(D("Photos/new")), `${Date.now() - t1} ms ${cold.out}`);
  nas = start("yyfsd", ["-c", f("nas.ini"), "-v"]); await idle(60000); check("and arrives later", sumf(D("Documents/unsent.bin")) === sum(big));
  await unmount(); setCache("keep_days = 0.00005"); await mount(); await idle(); sumf(M("Photos/p2")); await sleep(11000);
  check("copies not used for a while are removed, the files stay", cached() <= 1 && sh("ls m/Photos").out.includes("p2") && sumf(M("Photos/p2")) === sumf(D("Photos/p2")), () => cached() + " MB");
  await unmount(); setCache(""); await mount(); await idle();
  // reading only a part of a large file brings only that part
  as(f("yyfs"), ["-c", conf, "free"]); await soon(() => cached() <= 1); const part = sh("tail -c 1000 m/Movies/huge.bin | sha1sum").out.slice(0, 40);
  check("a part of a large file comes without the rest", part === sum(huge.subarray(-1000)) && cached() < 20, () => cached() + " MB, " + part + app.log.slice(-900));

  if (process.env.BIG) { // more than the whole cache may hold
    sh("for i in 1 2 3 4 5 6; do cat home/huge; done > m/Movies/giant.bin"); await idle(200000);
    check("a file of 1.2 GB arrives", fs.statSync(D("Movies/giant.bin")).size === 1.2e9 && sumf(D("Movies/giant.bin")) === sumf(M("Movies/giant.bin")), () => app.log.slice(-500));
    as(f("yyfs"), ["-c", conf, "free"]); await soon(() => cached() <= 1); check("and comes back", sumf(M("Movies/giant.bin")) === sumf(D("Movies/giant.bin")));
  }

  // --- a database, many files, two at once
  const db = as("python3", ["-c", `import sqlite3\nc=sqlite3.connect("${M("Documents/t.db")}")\nc.execute("create table t(a,b)")\nfor i in range(300):\n  c.execute("insert into t values(?,?)",(i,"x"*500))\n  if i%30==0: c.commit()\nc.commit();print(c.execute("pragma integrity_check").fetchone()[0], c.execute("select count(*) from t").fetchone()[0])`]);
  await idle(); check("a database works, and arrives whole", db.out.trim() === "ok 300" && as("python3", ["-c", `import sqlite3\nc=sqlite3.connect("file:${D("Documents/t.db")}?immutable=1",uri=True)\nprint(c.execute("pragma integrity_check").fetchone()[0], c.execute("select count(*) from t").fetchone()[0])`]).out.trim() === "ok 300", db.out);
  const t2 = Date.now(); sh("mkdir m/Projects/many; for i in $(seq 1500); do echo $i > m/Projects/many/$i; done"); const w = Date.now() - t2; await idle(120000);
  check("1,500 small files arrive", fs.readdirSync(D("Projects/many")).length === 1500 && text(D("Projects/many/777")) === "777\n", () => app.log.slice(-600)); console.log(`     written in ${w} ms, on the NAS after ${Date.now() - t2} ms`);
  sh("rm -r m/Projects/many"); await idle(60000); check("and are removed", !fs.existsSync(D("Projects/many")));
  const par = sh("for i in 1 2 3 4 5 6 7 8; do (cat m/Movies/huge.bin | sha1sum) & done; wait").out.trim().split("\n"); check("eight programs read one file", par.length === 8 && par.every((x) => x.startsWith(sum(huge))), par.join());
  const open = as("python3", ["-c", `import os\nf=open("${M("Documents/open.txt")}","w+")\nf.write("kept\\n");f.flush();os.unlink(f.name);f.write("more\\n");f.flush();f.seek(0);print(f.read(),end="");f.truncate(2);print(os.fstat(f.fileno()).st_size, os.path.exists(f.name))`]); await idle(); check("a removed file stays readable while it is open", open.out === "kept\nmore\n2 False\n" && !fs.existsSync(D("Documents/open.txt")), open.out);
  check("no unfinished files are left on the NAS", !spawnSync("find", [f("files"), "-path", "*/.yyfs/tmp/*"], { encoding: "utf8" }).stdout.trim(), () => spawnSync("find", [f("files"), "-path", "*/.yyfs/tmp/*"], { encoding: "utf8" }).stdout);
  await unmount(); check("stops cleanly again", app.code === 0, () => app.log.slice(-1500));
  for (const p of [nas, hub]) p.kill("SIGTERM"); await soon(() => nas.code !== undefined && hub.code !== undefined, 12000);
  const dirty = procs.filter((p) => /Sanitizer|runtime error/.test(p.log)); check("no memory errors", !dirty.length, () => dirty.map((p) => p.log.slice(p.log.search(/ERROR|WARNING: |runtime error/)).slice(0, 2400)).join("\n"));
}
try { await main(); } catch (e) { failed++; console.log("FAIL", e.stack); for (const p of procs) console.log("--- " + p.spawnargs.slice(-4).join(" ") + "\n" + p.log.slice(-1500)); }
spawnSync("fusermount3", ["-uz", f("m")]); for (const p of procs) if (p.code === undefined) p.kill("SIGKILL"); spawnSync("pkill", ["-KILL", "-f", `${dir}/`]);
if (process.env.KEEP) console.log(dir); else fs.rmSync(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
