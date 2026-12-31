// The iPhone app on a simulator, against a real hub and NAS in a small Linux VM.  node tests/ios.mjs [build-dir]
// Needs a Mac with Xcode and qemu, and build/vm from OFFICE=1 tests/vm/build.sh. Pictures of the screen go to out-ci/.
import { spawn, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { nas, startVm } from "./vm/vm.mjs";

const root = path.resolve(import.meta.dirname, ".."), b = (n) => path.resolve(root, process.argv[2] ?? "build", n), out = path.join(root, "out-ci");
const dir = fs.mkdtempSync(path.join(tmpdir(), "yyfs-ios-")), f = (n) => path.join(dir, n), sample = (n) => path.join(root, "public/samples", n);
let passed = 0, failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : "\n     " + String(detail).slice(0, 6000)}`); return ok; };
const soon = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } } return false; };
const sh = (c, ...a) => execFileSync(c, a, { encoding: "utf8", maxBuffer: 1e9, stdio: ["ignore", "pipe", "pipe"] }), simctl = (...a) => sh("xcrun", "simctl", ...a);
const web = http.createServer((q, r) => fs.createReadStream(path.join(root, decodeURIComponent(q.url))).on("error", () => r.destroy()).pipe(r)).listen(18199, "127.0.0.1"); // 10.0.2.2 for the VM
const put = async (file, to) => { const o = await nas(`wget -q -O '${to}' 'http://10.0.2.2:18199/${path.relative(root, file)}'; sha1sum < '${to}'`); if (!o.includes(sha(file))) throw new Error(`cannot copy ${file}: ${o}`); };
const sha = (p) => createHash("sha1").update(fs.readFileSync(p)).digest("hex");
fs.mkdirSync(out, { recursive: true });

const vm = startVm(b("vm"));
let sim, runs = 0;
/** One test of ios/Tests/Tests.swift, with its pictures. */
const ui = (name, what) => {
  const res = f(`r${++runs}.xcresult`);
  // what the app is busy with, should it not answer
  if (name === "test1Backup") spawn("sh", ["-c", `for i in 1 2 3 4 5 6 7 8; do sleep 20; sample yyfs 2 -mayDie -file "${out}/sample$i.txt"; done; top -l 1 -n 12 -o cpu > "${out}/top.txt"`], { stdio: "ignore", detached: true }).unref();
  const r = spawnSync("xcodebuild", ["test-without-building", "-project", "ios/yyfs.xcodeproj", "-scheme", "yyfs", "-destination", `id=${sim}`, "-derivedDataPath", b("ios"), "-resultBundlePath", res, `-only-testing:Tests/Tests/${name}`], { cwd: root, encoding: "utf8", maxBuffer: 1e9, timeout: 600000 });
  fs.appendFileSync(path.join(out, "tests.txt"), r.stdout + r.stderr);
  try {
    sh("xcrun", "xcresulttool", "export", "attachments", "--path", res, "--output-path", f(`a${runs}`));
    for (const t of JSON.parse(fs.readFileSync(f(`a${runs}/manifest.json`), "utf8"))) for (const a of t.attachments) if (/\.png$/.test(a.exportedFileName) && /^\d/.test(a.suggestedHumanReadableName)) fs.copyFileSync(f(`a${runs}/${a.exportedFileName}`), path.join(out, a.suggestedHumanReadableName.replace(/_\d+_[-0-9A-F]+\.png$/, "").replace(/ /g, "-") + ".png"));
  } catch (e) { console.log("no pictures:", e.message.slice(0, 300)); }
  return check(what, r.status === 0, (/error: [\s\S]{0,5000}/.exec(r.stdout)?.[0] ?? (r.stdout + r.stderr).slice(-3000)));
};

const log = async () => fs.writeFileSync(path.join(out, "nas.txt"), await nas("tail -60 /data/hub.log; tail -60 /data/nas.log").catch(() => vm.log().slice(-3000)));
try {
  if (!(await soon(() => /test NAS is up/.test(vm.log()), 240000))) throw new Error("the VM does not start\n" + vm.log().slice(-3000));
  const env = { ...process.env, HOME: dir }, cli = (args, input) => { const r = spawnSync(b("yyfs-cli"), ["-c", f("client.ini"), ...args], { input, encoding: "utf8", env, timeout: 60000 }); return r.stdout + r.stderr; };
  await soon(async () => (await fetch("http://localhost:18190/")).ok, 60000);
  cli(["login", "http://localhost:18190", "anna"], "a long password\n");
  const code = /yyfsd pair (\S+) (\S+)/.exec(cli(["code", "home"])), paired = await nas(`/yyfsd -c /data/nas.ini pair ${code[1]} ${code[2]} && touch /data/run`);
  check("the NAS is ready", await soon(async () => /online/.test(await nas("cat /data/hub.log")), 30000), paired);
  await nas("mkdir -p /data/files/anna/Movies /data/files/anna/Documents /data/files/anna/Projects"); // the others come with the first visit
  await nas("echo 'hello from the NAS' > Documents/note.txt");
  await put(sample("movies/tidal.mp4"), "Movies/Tidal.mp4");
  await nas("printf 'def hello():\\n    return 42  # an answer\\n' > Projects/hello.py");
  await put(sample("docs/lakeside-weekend.pdf"), "Documents/Lake.pdf");
  await put(path.join(root, "tests/letter.docx"), "Documents/Letter.docx");

  // --- a new iPhone with photos on it
  const all = JSON.parse(simctl("list", "devices", "available", "-j")).devices, phones = Object.entries(all).filter(([k]) => /iOS/.test(k)).sort(([a], [c]) => c.localeCompare(a, "en", { numeric: true })).flatMap(([, v]) => v).filter((d) => /^iPhone \d+( Pro)?$/.test(d.name));
  sim = phones[0].udid; console.log("     " + phones[0].name);
  simctl("boot", sim); simctl("bootstatus", sim);
  fs.copyFileSync(sample("photos/alpine-lake.jpg"), f("IMG_7001.JPG"));
  sh("sips", "-s", "format", "heic", sample("photos/harbour-lights.jpg"), "--out", f("IMG_7002.HEIC"));
  fs.copyFileSync(sample("movies/ember.mp4"), f("IMG_7003.MP4"));
  simctl("addmedia", sim, f("IMG_7001.JPG"), f("IMG_7002.HEIC"), f("IMG_7003.MP4"));
  await sleep(5000);

  const list = async () => (await nas("find Photos -type f ! -path '*/.yyfs/*' -exec sha1sum {} +")).split("\n").map((l) => [l.slice(0, 40), l.slice(42)]).filter((x) => x[1]).sort((x, y) => (x[1] < y[1] ? -1 : 1));
  if (ui("test1Backup", "logs in, and backs up the photos of the phone")) {
    const now = await list(), sums = now.map((x) => x[0]), names = now.map((x) => x[1]).join("\n");
    console.log(names.replace(/^/gm, "     "));
    check("the photos are on the NAS, bit for bit", [f("IMG_7001.JPG"), f("IMG_7002.HEIC"), f("IMG_7003.MP4")].every((p) => sums.includes(sha(p))), names);
    const previews = +(await nas("ls Photos/.yyfs/thumbs | wc -l")); check("with previews made by the phone, since this NAS has no FFmpeg", previews >= 6, previews);
    const same = async () => JSON.stringify(await list()) === JSON.stringify(now);
    ui("test2Smaller", "replaces them by small copies"); check("the originals stay on the NAS, and small copies are not sent", await same(), (await list()).join("\n"));
    ui("test3Remove", "removes them from the phone, and shows them from the NAS"); check("the originals are still on the NAS", await same(), (await list()).join("\n"));
  }
  ui("test4Files", "shows files, and one of them");
  ui("test5Movies", "plays a movie from the NAS");
  const before = await nas("sha1sum < Documents/Letter.docx");
  ui("test6Word", "edits a Word document");
  check("the changed document is on the NAS", await soon(async () => (await nas("sha1sum < Documents/Letter.docx")) !== before && /Phone/.test(await nas("unzip -p Documents/Letter.docx word/document.xml")), 15000), await nas("ls -l Documents"));
  ui("test7Desktop", "shows the web desktop, logged in");
  ui("test9Notes", "writes a note, edits a program, shows a PDF");
  check("the note is a file on the NAS", /milk and bread/.test(await nas("cat Documents/Notes/*.md")), await nas("ls -l Documents/Notes"));
  const py = await nas("cat Projects/hello.py"); check("the program was changed, nothing lost", py.includes("# phone") && py.includes("return 42"), py);
  check("and there are no conflicts", !/conflict/.test(await nas("ls Projects Documents/Notes")), await nas("ls Projects Documents/Notes"));
  ui("testASettings", "has settings");
  await log(); vm.kill("SIGKILL"); await sleep(1000);
  ui("test8Offline", "shows the home screen and photos when the NAS cannot be reached");
} catch (e) { failed++; console.log("FAIL", e.stack, e.stderr ?? ""); await log(); }
if (sim) try { fs.writeFileSync(path.join(out, "app.txt"), simctl("spawn", sim, "log", "show", "--last", "30m", "--style", "compact", "--predicate", 'process == "yyfs" AND NOT subsystem BEGINSWITH "com.apple.dt"').split("\n").filter((l, i, all) => /yyfs page|stopped for|WebContent|terminat/i.test(l) || i > all.length - 1500).join("\n")); const crash = path.join(process.env.HOME, "Library/Logs/DiagnosticReports"); for (const c of fs.readdirSync(crash).filter((x) => /^yyfs/.test(x))) fs.copyFileSync(path.join(crash, c), path.join(out, c)); } catch { /* nothing to see */ }
if (sim) spawnSync("xcrun", ["simctl", "shutdown", sim]);
vm.kill("SIGKILL"); web.close(); fs.rmSync(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
