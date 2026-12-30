/** A small shell over the browser-side file layer. The NAS will replace this with a real PTY. */
import { baseName, dirName, emptyTrash, fmtSize, join, listDir, mkdir, move, PROTECTED, readBlob, readText, trash, TRASH, useFs, visible, writeFile, kindOf } from "./fs";
import { DEVICE, NET, poolOf } from "./mock";
import { openPath } from "./open";
import { useSettings } from "./store";

export type Sh = { cwd: string; history: string[]; started: number };
export const CLEAR = "\x00clear", EXIT = "\x00exit";
const c = (n: number, s: string) => `\x1b[${n}m${s}\x1b[0m`;
const nodes = () => useFs.getState().nodes;

export function resolve(cwd: string, p = "") {
  if (p === "~" || p.startsWith("~/")) p = "/" + p.slice(2);
  const out: string[] = [];
  for (const s of (p.startsWith("/") ? p : cwd + "/" + p).split("/")) { if (s === "..") out.pop(); else if (s && s !== ".") out.push(s); }
  return "/" + out.join("/");
}
export function tokenize(line: string) {
  const out: string[] = []; let cur = "", q = "", has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === q) q = ""; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else if (ch === "\\" && i + 1 < line.length) { cur += line[++i]; has = true; }
    else if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ""; has = false; }
    else if (ch === ">") { if (cur || has) out.push(cur); cur = ""; has = false; if (line[i + 1] === ">") { i++; out.push("\x01>>"); } else out.push("\x01>"); }
    else cur += ch;
  }
  if (q) throw new Error("unclosed quote");
  if (cur || has) out.push(cur);
  return out;
}
const must = (p: string, raw: string) => { const n = p === "/" ? { path: "/", dir: true, size: 0, mtime: 0, id: "/" } : nodes()[p]; if (!n) throw new Error(`${raw}: no such file or directory`); return n; };
const isDir = (p: string) => p === "/" || !!nodes()[p]?.dir;
const up = (ms: number) => { const m = Math.floor(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

type Cmd = [string, (a: string[], sh: Sh) => string | Promise<string>];
export const CMDS: Record<string, Cmd> = {
  help: ["list commands", () => Object.entries(CMDS).map(([k, v]) => `  ${c(36, k.padEnd(10))} ${v[0]}`).join("\n") + "\n\nOutput can be written to a file with > or >>."],
  ls: ["list a folder (-l details, -a hidden)", (a, sh) => {
    const f = a.filter((x) => x.startsWith("-")).join(""), raw = a.find((x) => !x.startsWith("-")) ?? ".", p = resolve(sh.cwd, raw), n = must(p, raw);
    const items = n.dir ? listDir(nodes(), p).filter((x) => f.includes("a") || visible({ ...x, path: "/" + baseName(x.path) })) : [n];
    const name = (x: { path: string; dir: boolean }) => (x.dir ? c(34, baseName(x.path) + "/") : kindOf(x) === "code" ? c(32, baseName(x.path)) : baseName(x.path));
    return f.includes("l") ? items.map((x) => `${x.dir ? "drwxr-xr-x" : "-rw-r--r--"}  ${useSettings.getState().user}  ${(x.dir ? "-" : fmtSize(x.size)).padStart(8)}  ${new Date(x.mtime).toISOString().slice(0, 16).replace("T", " ")}  ${name(x)}`).join("\n") : items.map(name).join("  ");
  }],
  cd: ["change folder", (a, sh) => { const p = resolve(sh.cwd, a[0] ?? "/"); if (!must(p, a[0] ?? "/").dir) throw new Error(`${a[0]}: not a directory`); sh.cwd = p; return ""; }],
  pwd: ["print current folder", (_, sh) => sh.cwd],
  cat: ["print a text file", async (a, sh) => { if (!a.length) throw new Error("missing file name"); const out = []; for (const r of a) { const n = must(resolve(sh.cwd, r), r); if (n.dir) throw new Error(`${r}: is a directory`); if (!["text", "code"].includes(kindOf(n))) throw new Error(`${r}: binary file`); out.push((await readText(n.path)).replace(/\n$/, "")); } return out.join("\n"); }],
  open: ["open a file or folder in its app", (a, sh) => { const p = resolve(sh.cwd, a[0] ?? "."); must(p, a[0] ?? "."); if (p === "/") return "Files is already the root view."; openPath(p); return ""; }],
  mkdir: ["create folders", (a, sh) => { if (!a.length) throw new Error("missing folder name"); for (const r of a.filter((x) => x !== "-p")) { const p = resolve(sh.cwd, r); if (nodes()[p]) throw new Error(`${r}: already exists`); if (a.includes("-p")) { let d = ""; for (const s of p.split("/").slice(1)) { d += "/" + s; if (!nodes()[d]) mkdir(d); } } else { if (!isDir(dirName(p))) throw new Error(`${r}: parent folder does not exist`); mkdir(p); } } return ""; }],
  touch: ["create an empty file", async (a, sh) => { if (!a.length) throw new Error("missing file name"); for (const r of a) { const p = resolve(sh.cwd, r); if (!isDir(dirName(p))) throw new Error(`${r}: parent folder does not exist`); if (!nodes()[p]) await writeFile(p, ""); } return ""; }],
  cp: ["copy a file", async (a, sh) => { if (a.length !== 2) throw new Error("usage: cp <file> <target>"); const s = must(resolve(sh.cwd, a[0]), a[0]); if (s.dir) throw new Error("copying folders is not supported yet"); let t = resolve(sh.cwd, a[1]); if (isDir(t)) t = join(t, baseName(s.path)); if (!isDir(dirName(t))) throw new Error(`${a[1]}: parent folder does not exist`); await writeFile(t, await readBlob(s.path)); return ""; }],
  mv: ["move or rename", (a, sh) => { if (a.length !== 2) throw new Error("usage: mv <source> <target>"); const s = must(resolve(sh.cwd, a[0]), a[0]); let t = resolve(sh.cwd, a[1]); if (isDir(t)) t = join(t, baseName(s.path)); if (!isDir(dirName(t))) throw new Error(`${a[1]}: parent folder does not exist`); const e = move(s.path, t); if (e) throw new Error(e); return ""; }],
  rm: ["move to Trash (-r for folders)", (a, sh) => { const ps = a.filter((x) => !x.startsWith("-")); if (!ps.length) throw new Error("missing file name"); for (const r of ps) { const n = must(resolve(sh.cwd, r), r); if (n.path === "/" || PROTECTED.includes(n.path)) throw new Error(`${r}: system folder`); if (n.dir && !a.some((x) => /^-\w*r/.test(x))) throw new Error(`${r}: is a directory (use -r)`); const e = trash(n.path); if (e) throw new Error(e); } return ""; }],
  grep: ["search text: grep <word> <files>", async (a, sh) => { const i = a.includes("-i"), [pat, ...fs] = a.filter((x) => x !== "-i"); if (!pat || !fs.length) throw new Error("usage: grep [-i] <word> <files>"); const out: string[] = []; for (const r of fs) { const n = must(resolve(sh.cwd, r), r); if (n.dir) continue; for (const l of (await readText(n.path)).split("\n")) { const at = i ? l.toLowerCase().indexOf(pat.toLowerCase()) : l.indexOf(pat); if (at >= 0) out.push((fs.length > 1 ? c(35, r) + ": " : "") + l.slice(0, at) + c(31, l.slice(at, at + pat.length)) + l.slice(at + pat.length)); } } return out.join("\n"); }],
  find: ["find by name: find <text>", (a, sh) => Object.keys(nodes()).filter((p) => (sh.cwd === "/" || p.startsWith(sh.cwd + "/")) && !p.startsWith(TRASH) && baseName(p).toLowerCase().includes((a[0] ?? "").toLowerCase())).sort().join("\n")],
  tree: ["show folders as a tree", (a, sh) => { const p = resolve(sh.cwd, a[0]); must(p, a[0] ?? "."); const w = (d: string, pre: string): string[] => { const l = listDir(nodes(), d).filter(visible); return l.flatMap((n, i) => [pre + (i === l.length - 1 ? "└── " : "├── ") + (n.dir ? c(34, baseName(n.path)) : baseName(n.path)), ...(n.dir ? w(n.path, pre + (i === l.length - 1 ? "    " : "│   ")) : [])]); }; return [c(34, p), ...w(p, "")].join("\n"); }],
  echo: ["print text", (a) => a.join(" ")],
  df: ["storage use (demo figures)", () => `Pool         Size     Used     Free\n${poolOf(useSettings.getState().raid).name}    ${fmtSize(poolOf(useSettings.getState().raid).total).padEnd(8)} ${fmtSize(poolOf(useSettings.getState().raid).used).padEnd(8)} ${fmtSize(poolOf(useSettings.getState().raid).total - poolOf(useSettings.getState().raid).used)}`],
  neofetch: ["system summary (demo figures)", (_, sh) => { const art = ["╭───────────╮", "│ ● ═══════ │", "├───────────┤", "│ ● ═══════ │", "├───────────┤", "│ ● ═══════ │", "╰───────────╯"], info = [c(1, useSettings.getState().user) + "@" + c(1, useSettings.getState().serverName), "─".repeat(18), `Model    ${DEVICE.model}`, `CPU      ${DEVICE.cpu}`, `Memory   ${DEVICE.memory}`, `Storage  ${fmtSize(poolOf(useSettings.getState().raid).total)}, ${poolOf(useSettings.getState().raid).level}`, `Session  ${up(Date.now() - sh.started)}`]; return art.map((l, i) => c(35, l) + "   " + info[i]).join("\n"); }],
  ip: ["network address (demo figures)", () => `eth0  ${NET.ip}  gateway ${NET.gateway}  ${NET.speed}`],
  date: ["date and time", () => new Date().toString()],
  whoami: ["current user", () => useSettings.getState().user],
  uname: ["system name", () => `yyfs ${DEVICE.version}`],
  history: ["previous commands", (_, sh) => sh.history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`).join("\n")],
  "empty-trash": ["delete everything in the Trash", () => { emptyTrash(); return ""; }],
  clear: ["clear the screen", () => CLEAR],
  exit: ["close this window", () => EXIT],
};
export async function run(line: string, sh: Sh): Promise<string> {
  let out = "";
  for (const part of line.split("&&")) {
    try {
      let a = tokenize(part), to: [string, string] | null = null;
      if (!a.length) continue;
      const r = a.findIndex((x) => x[0] === "\x01");
      if (r >= 0) { if (!a[r + 1]) throw new Error("missing file after >"); to = [a[r].slice(1), resolve(sh.cwd, a[r + 1])]; a = [...a.slice(0, r), ...a.slice(r + 2)]; }
      const cmd = Object.hasOwn(CMDS, a[0]) ? CMDS[a[0]] : null;
      if (!cmd) return out + c(31, `${a[0]}: command not found`) + ". Type help to see what works here.";
      let res = await cmd[1](a.slice(1), sh);
      if (to) {
        if (isDir(to[1])) throw new Error(`${to[1]}: is a directory`);
        if (!isDir(dirName(to[1]))) throw new Error(`${to[1]}: parent folder does not exist`);
        const old = to[0] === ">>" && nodes()[to[1]] ? await readText(to[1]) : "";
        // eslint-disable-next-line no-control-regex
        await writeFile(to[1], old + res.replace(/\x1b\[\d+m/g, "") + "\n"); res = "";
      }
      if (res === CLEAR || res === EXIT) return res;
      if (res) out += (out ? "\n" : "") + res;
    } catch (e) { return (out ? out + "\n" : "") + c(31, (e as Error).message); }
  }
  return out;
}
export function complete(line: string, sh: Sh): { add: string; options: string[] } {
  const m = /(\S*)$/.exec(line.replace(/\\ /g, "\x02"))![1].replace(/\x02/g, " "), first = !line.trimStart().includes(" ");
  const slash = m.lastIndexOf("/") + 1, stem = m.slice(slash);
  const opts = first ? Object.keys(CMDS).filter((k) => k.startsWith(m)) : listDir(nodes(), resolve(sh.cwd, m.slice(0, slash) || ".")).filter((n) => baseName(n.path).toLowerCase().startsWith(stem.toLowerCase()) && (stem || visible(n))).map((n) => baseName(n.path) + (n.dir ? "/" : ""));
  if (!opts.length) return { add: "", options: [] };
  let pre = opts[0]; for (const o of opts) while (!o.toLowerCase().startsWith(pre.toLowerCase())) pre = pre.slice(0, -1);
  const add = pre.slice(first ? m.length : stem.length).replace(/ /g, "\\ ") + (opts.length === 1 && !pre.endsWith("/") ? " " : "");
  return { add, options: opts.length > 1 && !add ? opts : [] };
}
