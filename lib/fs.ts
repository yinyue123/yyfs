"use client";
/**
 * File layer. Everything the apps know about storage goes through this module, so the
 * browser-side implementation (IndexedDB plus bundled samples) can be swapped for the
 * NAS HTTP API without touching the apps.
 */
import { useEffect, useState } from "react";
import { create } from "zustand";
import { del, get as idbGet, set as idbSet } from "idb-keyval";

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
export const PROTECTED = ["/Documents", "/Photos", "/Movies", "/Downloads", "/Projects", TRASH];

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1) || "yyfs";
export const dirName = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
export const join = (d: string, n: string) => (d === "/" ? "/" + n : d + "/" + n);
export const ext = (p: string) => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();

const EXT: Record<string, Kind> = {};
const reg = (k: Kind, list: string) => list.split(" ").forEach((e) => (EXT[e] = k));
reg("image", "jpg jpeg png gif webp svg avif bmp");
reg("video", "mp4 webm mov m4v ogv mkv");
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
type FsState = { nodes: Record<string, FNode>; ready: boolean };
export const useFs = create<FsState>(() => ({ nodes: {}, ready: false }));

let saveTimer: ReturnType<typeof setTimeout> | undefined;
const commit = (nodes: Record<string, FNode>) => {
  useFs.setState({ nodes });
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
  const saved = await idbGet<Record<string, FNode>>("nodes").catch(() => undefined);
  useFs.setState({ nodes: saved ?? seed(), ready: true });
}

export const listDir = (n: Record<string, FNode>, dir: string) =>
  Object.values(n).filter((f) => f.path !== dir && dirName(f.path) === dir)
    .sort((a, b) => Number(b.dir) - Number(a.dir) || baseName(a.path).localeCompare(baseName(b.path), undefined, { numeric: true }));
export const visible = (f: FNode) => !f.path.startsWith("/.");

export async function readBlob(path: string): Promise<Blob> {
  const n = nodes()[path];
  if (!n || n.dir) throw new Error(`${baseName(path)} could not be found.`);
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

export async function writeFile(path: string, data: Blob | string | Uint8Array | ArrayBuffer) {
  const blob = new Blob([data as BlobPart], { type: mimeOf(path) });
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
    if (p === path || p.startsWith(path + "/")) { mem.delete(n.id); void del(key(n.id)).catch(() => {}); } else out[p] = n;
  }
  commit(out);
}
export const emptyTrash = () => listDir(nodes(), TRASH).forEach((n) => removeForever(n.path));
export async function duplicate(path: string) {
  const e = ext(path), stem = baseName(path).slice(0, e ? -e.length - 1 : undefined);
  await writeFile(uniquePath(dirName(path), `${stem} copy${e ? "." + e : ""}`), await readBlob(path));
}
export async function importFiles(files: Iterable<File>, dir: string) {
  const out: string[] = [];
  for (const f of files) { const p = uniquePath(dir, f.name.replace(/\//g, "-")); await writeFile(p, f); out.push(p); }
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

/** URL usable in src attributes; object URLs are released when no longer needed. */
export function useFileUrl(path?: string | null) {
  const n = useFs((s) => (path ? s.nodes[path] : undefined));
  const [url, setUrl] = useState<string>();
  const id = n?.id, src = n?.src, mtime = n?.mtime;
  useEffect(() => {
    if (!path || !id || src) return;
    let u: string | undefined, dead = false;
    readBlob(path).then((b) => { if (!dead) setUrl((u = URL.createObjectURL(b))); }).catch(() => {});
    return () => { dead = true; if (u) URL.revokeObjectURL(u); setUrl(undefined); };
  }, [path, id, src, mtime]);
  return src ?? url;
}
