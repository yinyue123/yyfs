"use client";
/**
 * File layer. Everything the apps know about storage goes through this module. With a NAS
 * (nas.ts) it works on the real files; changes show at once and are taken back if the NAS
 * refuses them. Without one it keeps sample files in the browser (IndexedDB).
 */
import { useEffect, useState, type RefObject } from "react";
import { create } from "zustand";
import { del, get as idbGet, set as idbSet } from "idb-keyval";
import { call, isRemote, nasEvents, NasError, readNas, readTree, startWorker, streamUrl, writeNas, type NasNode } from "./nas";

export type FNode = {
  id: string;
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
  /** Bundled sample served from /public; cleared on first write. */
  src?: string;
  /** Inline starter text; cleared on first write. */
  text?: string;
  /** Original location, for items in the Trash. */
  from?: string;
};
export type Kind = "folder" | "image" | "video" | "audio" | "pdf" | "word" | "excel" | "ppt" | "code" | "text" | "other";

export const TRASH = "/.Trash";
export const PROTECTED = ["/Documents", "/Photos", "/Movies", "/Downloads", "/Projects", "/Family", TRASH];

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1) || "yyfs";
export const dirName = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
export const join = (d: string, n: string) => (d === "/" ? "/" + n : d + "/" + n);
export const ext = (p: string) => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();

const EXT: Record<string, Kind> = {};
const reg = (k: Kind, list: string) => list.split(" ").forEach((e) => (EXT[e] = k));
reg("image", "jpg jpeg png gif webp svg avif bmp heic heif");
reg("video", "mp4 webm mov m4v ogv mkv avi wmv flv mpg mpeg m2ts 3gp");
reg("audio", "mp3 wav ogg m4a flac");
reg("pdf", "pdf");
reg("word", "docx");
reg("excel", "xlsx");
reg("ppt", "pptx");
reg("code", "js jsx ts tsx mjs py html css json yml yaml sh rs go c h cpp java toml xml sql conf");
reg("text", "txt md log csv");
export const kindOf = (n: Pick<FNode, "path" | "dir">): Kind => (n.dir ? "folder" : EXT[ext(n.path)] ?? "other");
export const KIND_LABEL: Record<Kind, string> = { folder: "Folder", image: "Image", video: "Movie", audio: "Audio", pdf: "PDF document", word: "Word document", excel: "Excel workbook", ppt: "PowerPoint presentation", code: "Source code", text: "Text", other: "File" };

export function mimeOf(p: string) {
  const e = ext(p), k = EXT[e];
  const M: Record<string, string> = {
    pdf: "application/pdf", svg: "image/svg+xml", jpg: "image/jpeg", mov: "video/quicktime", m4v: "video/mp4", mp3: "audio/mpeg",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  if (M[e]) return M[e];
  if (k === "image" || k === "video" || k === "audio") return `${k}/${e}`;
  return k === "code" || k === "text" ? "text/plain" : "application/octet-stream";
}

export const fmtSize = (n: number) => {
  if (n < 1000) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 1000 && i < 3);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
};
export const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/* ---------- starter content ---------- */
const D = (m: number, d: number, h = 10) => new Date(2026, m - 1, d, h).getTime();
const day = 864e5;

function seed(): Record<string, FNode> {
  const out: Record<string, FNode> = {};
  let i = 0;
  const add = (path: string, mtime: number, o: Partial<FNode> = {}) => {
    out[path] = { id: "seed" + i++, path, dir: false, size: o.text ? new Blob([o.text]).size : 0, mtime, ...o };
  };
  for (const d of PROTECTED) add(d, D(12, 1), { dir: true });
  add("/Projects/weather-station", D(11, 20), { dir: true });
  const doc = (p: string, f: string, t: number, size: number) => add(p, t, { src: "/samples/docs/" + f, size });
  doc("/Documents/Home Server Guide.docx", "home-server-guide.docx", D(12, 18), 10272);
  doc("/Documents/Household Budget.xlsx", "household-budget.xlsx", D(12, 21), 7010);
  doc("/Documents/Family Archive.pptx", "family-archive.pptx", D(12, 9), 90853);
  doc("/Documents/Lakeside Weekend.pdf", "lakeside-weekend.pdf", D(11, 28), 29076);
  add("/Documents/Shopping list.txt", D(12, 27), { text: "Coffee beans\nOat milk\nTwo 8 TB drives\nCat 6 cable, 3 m\nLight bulbs (E27)\n" });
  add("/Documents/Welcome.md", D(12, 28), { text: "# Welcome to yyfs\n\nThis is the front end of your NAS.\n\n- Open **Files** to browse, upload and organise\n- Double-click a file to open it in the right app\n- Narrow the browser window to see the phone layout\n\nFiles are kept in this browser for now, until the server is connected.\n" });
  const ph: [string, number, number][] = [["Alpine Lake", D(12, 20), 26506], ["Golden Hour", D(12, 19), 28280], ["Dune Sea", D(12, 14), 25539], ["Northern Lights", D(12, 12), 25510], ["Misty Pines", D(12, 6), 50824], ["Sunset Swim", D(11, 30), 52246], ["Quiet Bay", D(11, 24), 50521], ["Downtown", D(11, 22), 93595], ["Second Summit", D(11, 15), 26744], ["Cedar Ridge", D(11, 8), 51348], ["Harbour Lights", D(10, 27), 101562], ["Still Water", D(10, 19), 26709], ["Desert Morning", D(10, 11), 23201], ["Night Camp", D(10, 10), 29640], ["Last Ferry", D(10, 4), 43954], ["Island Noon", D(10, 2), 50612]];
  for (const [n, t, size] of ph) add(`/Photos/${n}.jpg`, t, { src: `/samples/photos/${n.toLowerCase().replace(/ /g, "-")}.jpg`, size });
  add("/Movies/Tidal.mp4", D(12, 16), { src: "/samples/movies/tidal.mp4", size: 2151921 });
  add("/Movies/Aurora Timelapse.mp4", D(12, 3), { src: "/samples/movies/aurora-timelapse.mp4", size: 2160445 });
  add("/Movies/Ember.mp4", D(11, 11), { src: "/samples/movies/ember.mp4", size: 2175237 });
  const W = "/Projects/weather-station/";
  add(W + "main.py", D(11, 20), { text: `import time\n\nfrom sensors import read_all\nfrom store import append\n\nINTERVAL = 60\n\n\ndef main() -> None:\n    """Read every sensor once a minute and store the result."""\n    while True:\n        reading = read_all()\n        append(reading)\n        print(f"{reading.temperature:.1f} C, {reading.humidity:.0f}%")\n        time.sleep(INTERVAL)\n\n\nif __name__ == "__main__":\n    main()\n` });
  add(W + "dashboard.tsx", D(11, 21), { text: `type Reading = { at: string; temperature: number };\n\nexport function Dashboard({ readings }: { readings: Reading[] }) {\n  const latest = readings.at(-1);\n  if (!latest) return <p>No readings yet.</p>;\n\n  return (\n    <section>\n      <h1>{latest.temperature.toFixed(1)}°</h1>\n      <time dateTime={latest.at}>{latest.at}</time>\n    </section>\n  );\n}\n` });
  add(W + "config.yaml", D(11, 19), { text: "station:\n  name: garden\n  interval: 60\nsensors:\n  - type: temperature\n    pin: 4\n  - type: humidity\n    pin: 5\n" });
  add(W + "README.md", D(11, 19), { text: "# Weather station\n\nLogs temperature and humidity from the garden.\n\n```sh\npython main.py\n```\n" });
  return out;
}

/* ---------- store ---------- */
/** error: why the list of files does not come, while it is tried again. */
type FsState = { nodes: Record<string, FNode>; ready: boolean; error: string };
export const useFs = create<FsState>(() => ({ nodes: {}, ready: false, error: "" }));

let saveTimer: ReturnType<typeof setTimeout> | undefined;
const commit = (nodes: Record<string, FNode>) => {
  useFs.setState({ nodes });
  if (isRemote()) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void idbSet("nodes", useFs.getState().nodes).catch(() => {}), 150);
};
const nodes = () => useFs.getState().nodes;
const key = (id: string) => "c:" + id;
/** Fallback for browsers that block IndexedDB (some private modes). */
const mem = new Map<string, Blob>();

let started = false;
export async function initFs() {
  if (started) return;
  started = true;
  if (isRemote()) return initRemote();
  const saved = await idbGet<Record<string, FNode>>("nodes").catch(() => undefined);
  useFs.setState({ nodes: saved ?? seed(), ready: true });
}

/** Contents by folder, worked out once for each state of the tree. */
const byDir = new WeakMap<Record<string, FNode>, Map<string, FNode[]>>();
const names = new Intl.Collator(undefined, { numeric: true });
export function listDir(n: Record<string, FNode>, dir: string) {
  let m = byDir.get(n);
  if (!m) {
    m = new Map();
    for (const f of Object.values(n)) { if (f.path === "/") continue; const d = dirName(f.path), l = m.get(d); if (l) l.push(f); else m.set(d, [f]); }
    byDir.set(n, m);
  }
  return [...(m.get(dir) ?? [])].sort((a, b) => Number(b.dir) - Number(a.dir) || names.compare(baseName(a.path), baseName(b.path)));
}
export const visible = (f: FNode) => !f.path.startsWith("/.");

export async function readBlob(path: string): Promise<Blob> {
  const n = nodes()[path];
  if (!n || n.dir) throw new Error(`${baseName(path)} could not be found.`);
  if (isRemote()) return readRemote(n);
  if (n.text !== undefined) return new Blob([n.text], { type: mimeOf(path) });
  if (n.src) {
    const r = await fetch(n.src);
    if (!r.ok) throw new Error(`${baseName(path)} could not be loaded.`);
    return r.blob();
  }
  return mem.get(n.id) ?? (await idbGet<Blob>(key(n.id)).catch(() => undefined)) ?? new Blob([]);
}
export const readText = async (p: string) => (await readBlob(p)).text();
export const readBytes = async (p: string) => new Uint8Array(await (await readBlob(p)).arrayBuffer());

export async function writeFile(path: string, data: Blob | string | Uint8Array | ArrayBuffer, mtime = Date.now()) {
  const blob = new Blob([data as BlobPart], { type: mimeOf(path) });
  if (isRemote()) return writeRemote(path, blob, mtime);
  const old = nodes()[path];
  const id = old?.id ?? crypto.randomUUID?.() ?? String(Math.random());
  try { await idbSet(key(id), blob); mem.delete(id); } catch { mem.set(id, blob); }
  commit({ ...nodes(), [path]: { id, path, dir: false, size: blob.size, mtime: Date.now() } });
}

export function uniquePath(dir: string, name: string) {
  const e = ext(name), stem = e ? name.slice(0, -e.length - 1) : name;
  let p = join(dir, name), i = 2;
  while (nodes()[p]) p = join(dir, `${stem} ${i++}${e ? "." + e : ""}`);
  return p;
}
export function mkdir(path: string) {
  commit({ ...nodes(), [path]: { id: "d" + Math.random(), path, dir: true, size: 0, mtime: Date.now() } });
  if (isRemote()) change("fs.mkdir", { path });
}
/** Moves or renames a node and everything below it. Returns an error message, or null. */
export function move(from: string, to: string, extra: Partial<FNode> = {}): string | null {
  if (from === to) return null;
  if (PROTECTED.includes(from)) return `${baseName(from)} is a system folder and can’t be moved.`;
  if (nodes()[to]) return `“${baseName(to)}” already exists here.`;
  if (to.startsWith(from + "/")) return "A folder can’t be moved into itself.";
  const out: Record<string, FNode> = {};
  for (const [p, n] of Object.entries(nodes())) {
    if (p === from) out[to] = { ...n, from: undefined, ...extra, path: to };
    else if (p.startsWith(from + "/")) { const np = to + p.slice(from.length); out[np] = { ...n, path: np }; }
    else out[p] = n;
  }
  commit(out);
  if (isRemote()) { rekey(from, to); change("fs.move", { from, to, ...(extra.from ? { origin: extra.from } : {}) }); }
  moveListeners.forEach((l) => l(from, to));
  return null;
}
/** Lets open editors follow a file that gets renamed, instead of re-creating the old one. */
export const moveListeners = new Set<(from: string, to: string) => void>();
export function trash(path: string): string | null {
  return move(path, uniquePath(TRASH, baseName(path)), { from: path });
}
export function restore(path: string) {
  const target = nodes()[path]?.from ?? join("/Documents", baseName(path));
  const dir = nodes()[dirName(target)] || dirName(target) === "/" ? dirName(target) : "/Documents";
  return move(path, uniquePath(dir, baseName(target)));
}
export function removeForever(path: string) {
  const out: Record<string, FNode> = {};
  for (const [p, n] of Object.entries(nodes())) {
    if (p === path || p.startsWith(path + "/")) { mem.delete(n.id); if (!isRemote()) void del(key(n.id)).catch(() => {}); } else out[p] = n;
  }
  commit(out);
  if (isRemote()) change("fs.remove", { path });
}
export const emptyTrash = () => listDir(nodes(), TRASH).forEach((n) => removeForever(n.path));
export async function duplicate(path: string) {
  const e = ext(path), stem = baseName(path).slice(0, e ? -e.length - 1 : undefined), to = uniquePath(dirName(path), `${stem} copy${e ? "." + e : ""}`);
  if (isRemote()) return copyRemote(path, to);
  await writeFile(to, await readBlob(path));
}
export async function importFiles(files: Iterable<File>, dir: string) {
  const out: string[] = [];
  for (const f of files) { const p = uniquePath(dir, f.name.replace(/\//g, "-")); try { await writeFile(p, f, f.lastModified); out.push(p); } catch (e) { say(`${f.name}: ${(e as Error).message}`); } }
  return out;
}
export async function download(path: string) {
  const url = URL.createObjectURL(await readBlob(path));
  const a = Object.assign(document.createElement("a"), { href: url, download: baseName(path) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export function chooseUpload(dir: string, accept = ""): Promise<string[]> {
  return new Promise((res) => {
    const i = Object.assign(document.createElement("input"), { type: "file", multiple: true, accept });
    i.onchange = () => res(importFiles(i.files ?? [], dir));
    i.oncancel = () => res([]);
    i.click();
  });
}

/* ---------- the NAS ---------- */
/** Messages for the person, shown by the desktop. */
export const notices = new Set<(text: string) => void>();
const say = (t: string) => notices.forEach((l) => l(t));

const fromNas = ([path, size, mtime, from]: NasNode, old?: FNode): FNode => ({ id: old?.id ?? "n:" + path, path, dir: size < 0, size: Math.max(0, size), mtime, ...(from ? { from } : {}) });
/** The version of each file that was read or written here. An edit is based on it. */
const seen = new Map<string, number>();
/** Uploads that are not finished: the NAS's list does not have them yet. */
const pending = new Map<string, FNode>();
/** Contents used lately, so that saving a file does not download it again. */
const cache = new Map<string, { mtime: number; blob: Blob }>();
let cached = 0;
function keep(path: string, mtime: number, blob: Blob) {
  forget(path);
  if (blob.size > 16e6) return;
  cache.set(path, { mtime, blob }); cached += blob.size;
  for (const p of cache.keys()) { if (cached <= 96e6) break; forget(p); }
}
function forget(path: string) { const c = cache.get(path); if (c) { cached -= c.blob.size; cache.delete(path); } }
function rekey(from: string, to: string) {
  for (const [p, t] of [...seen]) if (p === from || p.startsWith(from + "/")) { seen.delete(p); seen.set(to + p.slice(from.length), t); }
  for (const p of [...cache.keys()]) if (p === from || p.startsWith(from + "/")) { const c = cache.get(p)!; forget(p); keep(to + p.slice(from.length), c.mtime, c.blob); }
}

/** Changes go to the NAS in the order they were made. */
let order: Promise<unknown> = Promise.resolve();
function change(t: string, d: Record<string, unknown>) {
  // A file that is still on its way has to arrive first.
  const at = (d.from ?? d.path) as string, busy = [...writing].filter(([p]) => p === at || p.startsWith(at + "/")).map(([, w]) => w.catch(() => {}));
  order = Promise.all([order, ...busy]).then(() => call(t, d)).catch((e: Error) => { say(e.message); return reload().catch(() => {}); });
}
async function reload() {
  const old = nodes(), out: Record<string, FNode> = {};
  for (const n of await readTree()) out[n[0]] = fromNas(n, old[n[0]]);
  for (const [p, n] of pending) out[p] = n;
  useFs.setState({ nodes: out, ready: true, error: "" });
}
async function initRemote() {
  let first = true;
  nasEvents.changed = (set, del, all) => {
    if (all) return void reload().catch(() => {});
    const out = { ...nodes() };
    if (del.length) {
      const gone = new Set(del);
      for (const p of Object.keys(out)) for (let d = p; d !== "/"; d = dirName(d)) if (gone.has(d)) { if (!pending.has(p)) delete out[p]; break; }
    }
    for (const n of set) if (!pending.has(n[0])) out[n[0]] = fromNas(n, out[n[0]]);
    useFs.setState({ nodes: out });
  };
  // Changes made while the line was down were not announced.
  nasEvents.online = () => { if (!first) void reload().catch(() => {}); };
  await startWorker();
  for (;;) {
    try { await reload(); break; } catch (e) { useFs.setState({ error: (e as Error).message }); await new Promise((r) => setTimeout(r, 3000)); }
  }
  first = false;
}
async function readRemote(n: FNode) {
  const c = cache.get(n.path);
  if (c && c.mtime === n.mtime) { cache.delete(n.path); cache.set(n.path, c); seen.set(n.path, c.mtime); return c.blob; }
  if (pending.has(n.path)) await writing.get(n.path)?.catch(() => {});
  const r = await readNas(n.path), blob = new Blob(r.parts, { type: mimeOf(n.path) });
  seen.set(n.path, r.mtime);
  keep(n.path, r.mtime, blob);
  return blob;
}
const writing = new Map<string, Promise<void>>();
function writeRemote(path: string, blob: Blob, mtime: number) {
  const isNew = !nodes()[path];
  if (isNew) { const n = { id: crypto.randomUUID(), path, dir: false, size: blob.size, mtime }; pending.set(path, n); commit({ ...nodes(), [path]: n }); }
  const job = Promise.all([order, writing.get(path)?.catch(() => {})]).then(async () => {
    const base = isNew ? 0 : seen.get(path) ?? nodes()[path]?.mtime;
    try {
      const n = await writeNas(path, blob, mtime, base), old = nodes()[path], out = { ...nodes() };
      pending.delete(path);
      if (n[0] !== path) {
        // Someone else changed it. What is open here goes on as the second copy.
        out[n[0]] = { ...fromNas(n, old), path: n[0] };
        if (old) out[path] = { ...old, id: "n:" + path + ":" + n[2] };
        seen.delete(path); forget(path);
        say(`${baseName(path)} was also changed somewhere else. Your version is saved as “${baseName(n[0])}”.`);
      } else out[path] = fromNas(n, old);
      seen.set(n[0], n[2]); keep(n[0], n[2], blob);
      commit(out);
      if (n[0] !== path) { moveListeners.forEach((l) => l(path, n[0])); void reload().catch(() => {}); }
    } catch (e) {
      if (pending.delete(path)) { const out = { ...nodes() }; delete out[path]; commit(out); }
      throw e;
    }
  });
  writing.set(path, job);
  const done = () => { if (writing.get(path) === job) writing.delete(path); };
  job.then(done, done);
  return job;
}
async function copyRemote(from: string, to: string) {
  try { await order; await call("fs.copy", { from, to }); } catch (e) { say((e as Error).message); }
}

/** URL usable in src attributes; object URLs are released when no longer needed.
 *  size: a preview of about that many pixels is enough, for photos and movies on the NAS. */
export function useFileUrl(path?: string | null, size?: number) {
  const n = useFs((s) => (path ? s.nodes[path] : undefined));
  const [url, setUrl] = useState<string>();
  const id = n?.id, src = n?.src, mtime = n?.mtime;
  useEffect(() => {
    if (!path || !id || src) return;
    const kind = kindOf({ path, dir: false }), stop = new AbortController();
    if (isRemote() && !size && (kind === "video" || kind === "audio")) {
      const s = streamUrl(path, mtime ?? 0, mimeOf(path));
      if (s) { setUrl(s); return () => setUrl(undefined); }
    }
    let u: string | undefined, dead = false;
    // Animations and drawings are shown as they are.
    const small = isRemote() && size && (kind === "video" || (kind === "image" && !["svg", "gif"].includes(ext(path))));
    const get = small ? readNas(path, { preview: size, signal: stop.signal }).then((r) => new Blob(r.parts, { type: "image/jpeg" })).catch((e) => { if (e instanceof NasError && kind === "image" && (nodes()[path]?.size ?? 0) < 4e6) return readBlob(path); throw e; }) : readBlob(path);
    get.then((b) => { if (!dead) setUrl((u = URL.createObjectURL(b))); }).catch(() => {});
    return () => { dead = true; stop.abort(); if (u) URL.revokeObjectURL(u); setUrl(undefined); };
  }, [path, id, src, mtime, size]);
  return src ?? url;
}
/** Whether an element is on or near the screen: a library of thousands loads only what is looked at. */
export function useNear(ref: RefObject<Element | null>) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const o = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "300px" });
    o.observe(ref.current);
    return () => o.disconnect();
  }, [ref]);
  return near;
}
