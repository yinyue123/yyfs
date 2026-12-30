"use client";
/**
 * Software on the server: installed apps, containers, images, volumes and running jobs.
 *
 * Simulated in the browser for now. Nothing is downloaded or started. When the server exists,
 * keep the state shape and replace the actions at the bottom with calls to it.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { CATALOG } from "./catalog";
import { toast, useSettings, useWM } from "./store";

export type Tint = [string, string];
export type Spec = {
  id: string; name: string; image: string; icon: string; tint: Tint; mb: number;
  /** Port of the web page on this server. */ web?: number;
  ports: { port: number; host: number }[]; env: Record<string, string>; mounts: { path: string; share?: string }[];
  /** Installed from an uploaded image file rather than a registry. */ upload?: boolean;
};
export type Software = Spec & { running: boolean; since: number; installed: number };
export type Layer = { id: string; tot: number; cur: number };
export type Phase = "waiting" | "download" | "unpack" | "start" | "stop" | "delete" | "done" | "error" | "cancelled";
export type Job = { id: string; kind: "install" | "remove"; spec: Spec; data?: boolean; phase: Phase; layers: Layer[]; rate: number; step: number; error?: string; at: number; ended?: number };
export type Volume = { name: string; app: string; path: string; mb: number };
export type Img = { ref: string; mb: number; at: number };
type State = { software: Software[]; volumes: Volume[]; images: Img[]; jobs: Job[]; asking: string | null };

const fromCatalog = (id: string): Spec => { const a = CATALOG.find((x) => x.id === id)!; return { id, name: a.name, image: a.image, icon: a.icon, tint: a.tint, mb: a.mb, web: a.web && (a.ports[0].host ?? a.ports[0].port), ports: a.ports.map((p) => ({ port: p.port, host: p.host ?? p.port })), env: {}, mounts: (a.mounts ?? []).map((m) => ({ path: m.path, share: m.share })) }; };
const volumesOf = (s: Spec): Volume[] => s.mounts.filter((m) => !m.share).map((m, i) => ({ name: `yyfs-${s.id}-${i}`, app: s.id, path: m.path, mb: 4 + ((s.id.length * 37 + i * 91) % 240) }));
const seeded = ["syncthing", "uptime-kuma"].map(fromCatalog), T0 = new Date(2026, 11, 20, 9).getTime();

export const useEngine = create<State>()(persist(() => ({
  software: seeded.map((s): Software => ({ ...s, running: true, since: T0, installed: T0 })),
  volumes: seeded.flatMap(volumesOf), images: seeded.map((s) => ({ ref: s.image, mb: s.mb, at: T0 })), jobs: [] as Job[], asking: null as string | null,
}), { name: "yyfs-software", partialize: ({ asking: _a, ...s }) => ({ ...s, asking: null }), onRehydrateStorage: () => () => queueMicrotask(run) }));

const get = useEngine.getState, set = useEngine.setState;
export const isActive = (j: Job) => !j.ended;
export const totals = (j: Job) => j.layers.reduce((a, l) => ({ cur: a.cur + l.cur, tot: a.tot + l.tot }), { cur: 0, tot: 0 });
/** Overall progress in percent: the download is most of it, the last steps share the rest. */
export function percent(j: Job) {
  if (j.phase === "done") return 100;
  if (j.kind === "remove") return j.phase === "stop" ? 35 : 75;
  const { cur, tot } = totals(j), d = tot ? cur / tot : 0;
  return Math.floor(j.phase === "start" ? 97 : j.phase === "unpack" ? 88 + j.step * 8 : d * 88);
}
export const PHASE: Record<Phase, string> = { waiting: "Waiting", download: "Downloading", unpack: "Unpacking", start: "Starting", stop: "Stopping", delete: "Deleting", done: "Done", error: "Failed", cancelled: "Cancelled" };
export const phaseLabel = (j: Job) => (j.phase === "download" && j.spec.upload ? "Uploading" : j.phase === "done" ? (j.kind === "install" ? "Installed" : "Deleted") : PHASE[j.phase]);

/* ---------- the simulation ---------- */
const TICK = 200, LINE = 32e6;
let timer: ReturnType<typeof setInterval> | undefined;
function run() {
  if (timer || !get().jobs.some(isActive)) return;
  timer = setInterval(() => {
    const live = get().jobs.filter(isActive);
    if (!live.length) { clearInterval(timer); timer = undefined; return; }
    const loading = live.filter((j) => j.phase === "download" || j.phase === "waiting").length || 1;
    for (const j of live) step(j, LINE / loading);
  }, TICK);
}
const patch = (id: string, p: Partial<Job>) => set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
function step(j: Job, line: number) {
  const now = Date.now(), s = j.spec;
  if (j.kind === "remove") {
    const n = j.step + TICK / 1300;
    if (n < 1) return patch(j.id, { step: n });
    if (j.phase === "stop") return patch(j.id, { phase: "delete", step: 0 });
    useWM.getState().wins.filter((w) => w.args.path === "app:" + s.id).forEach((w) => void useWM.getState().close(w.id));
    set((x) => ({ software: x.software.filter((a) => a.id !== s.id), images: x.software.some((a) => a.id !== s.id && a.image === s.image) ? x.images : x.images.filter((i) => i.ref !== s.image), volumes: j.data ? x.volumes.filter((v) => v.app !== s.id) : x.volumes }));
    const { dock, tray, set: save } = useSettings.getState(), rest = (l: string[]) => l.filter((x) => x !== "app:" + s.id);
    save({ dock: rest(dock), tray: rest(tray) });
    patch(j.id, { phase: "done", ended: now });
    return toast(`${s.name} was deleted${j.data || !volumesOf(s).length ? "" : ". Its data was kept"}`);
  }
  if (j.phase === "waiting") return j.step >= 1 ? patch(j.id, { phase: "download", step: 0 }) : patch(j.id, { step: j.step + 0.34 });
  if (j.phase === "download") {
    if (!navigator.onLine) return patch(j.id, { phase: "error", ended: now, rate: 0, error: "The connection was lost during the download." });
    const { tot } = totals(j);
    // Small images would finish before anyone could see it, so they download a little slower.
    const rate = Math.min(line, tot / 5) * (0.7 + Math.random() * 0.6);
    let left = (rate * TICK) / 1000;
    const layers = j.layers.map((l) => ({ ...l })), open = layers.filter((l) => l.cur < l.tot).slice(0, 3);
    for (const [i, l] of open.entries()) { const n = Math.min(l.tot - l.cur, left / (open.length - i)); l.cur += n; left -= n; }
    const done = layers.every((l) => l.cur >= l.tot - 1);
    return patch(j.id, { layers, rate: j.rate ? j.rate * 0.85 + rate * 0.15 : rate, ...(done ? { phase: "unpack" as const, step: 0, rate: 0 } : {}) });
  }
  if (j.phase === "unpack") { const n = j.step + TICK / Math.min(4500, 900 + s.mb * 5); return n >= 1 ? patch(j.id, { phase: "start", step: 0 }) : patch(j.id, { step: n }); }
  const n = j.step + TICK / 1200;
  if (n < 1) return patch(j.id, { step: n });
  set((x) => ({
    software: [...x.software.filter((a) => a.id !== s.id), { ...s, running: true, since: now, installed: now }],
    images: [...x.images.filter((i) => i.ref !== s.image), { ref: s.image, mb: s.mb, at: now }],
    // Data kept from an earlier install is picked up again.
    volumes: [...x.volumes, ...volumesOf(s).filter((v) => !x.volumes.some((o) => o.name === v.name))],
  }));
  patch(j.id, { phase: "done", ended: now });
  toast(`${s.name} is installed`);
}

/* ---------- actions ---------- */
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
const uid = () => Date.now().toString(36) + hex(6);
const others = (app: string) => get().jobs.filter((j) => j.spec.id !== app || isActive(j)).slice(0, 30);

export function install(spec: Spec) {
  if (get().software.some((s) => s.id === spec.id) || get().jobs.some((j) => j.spec.id === spec.id && isActive(j))) return;
  const n = Math.max(2, Math.min(9, 3 + Math.round(Math.log2(spec.mb + 1) / 1.6))), w = Array.from({ length: n }, (_, i) => (i === 1 ? 3 : 0.3 + Math.random() * 1.4)), sum = w.reduce((a, b) => a + b, 0);
  set({ jobs: [{ id: uid(), kind: "install", spec, phase: "waiting", step: 0, rate: 0, at: Date.now(), layers: w.map((x) => ({ id: hex(12), tot: (x / sum) * spec.mb * 1e6, cur: 0 })) }, ...others(spec.id)] });
  run();
}
/** Install a catalogue app with its usual choices, on the first free ports. */
export function quickInstall(id: string) {
  const s = fromCatalog(id), taken = usedPorts(), was = s.ports[0]?.host;
  s.ports = s.ports.map((p) => { const host = freePort(p.host, taken); taken.add(host); return { ...p, host }; });
  install({ ...s, web: s.web === was ? s.ports[0]?.host : s.web });
}
export function remove(app: string, data: boolean) {
  const s = get().software.find((x) => x.id === app);
  if (!s || get().jobs.some((j) => j.spec.id === app && isActive(j))) return;
  set({ jobs: [{ id: uid(), kind: "remove", spec: s, data, phase: s.running ? "stop" : "delete", step: 0, rate: 0, at: Date.now(), layers: [] }, ...others(app)] });
  run();
}
export const cancel = (id: string) => set((s) => ({ jobs: s.jobs.map((j) => (j.id === id && isActive(j) && j.kind === "install" ? { ...j, phase: "cancelled", ended: Date.now(), rate: 0 } : j)) }));
export const dismiss = (id: string) => set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
export const clearFinished = () => set((s) => ({ jobs: s.jobs.filter(isActive) }));
export const retry = (j: Job) => { dismiss(j.id); install(j.spec); };
export const power = (app: string, running: boolean) => set((s) => ({ software: s.software.map((x) => (x.id === app ? { ...x, running, since: Date.now() } : x)) }));
export const askRemove = (app: string | null) => set({ asking: app });
export const removeVolume = (name: string) => set((s) => ({ volumes: s.volumes.filter((v) => v.name !== name) }));
export const openSoftware = (app: string) => { const s = get().software.find((x) => x.id === app); if (!s) return; if (!s.web) return toast(`${s.name} runs in the background and has no web page.`); if (!s.running) power(app, true); useWM.getState().open("web", { path: "app:" + app }); };
export const usedPorts = () => new Set([...get().software, ...get().jobs.filter((j) => isActive(j) && j.kind === "install").map((j) => j.spec)].flatMap((s) => s.ports.map((p) => p.host)));
export const freePort = (from: number, taken = usedPorts()) => { let p = from < 1024 ? 8080 : from; while (taken.has(p)) p++; return p; };
export const activeJob = (jobs: Job[], app: string) => jobs.find((j) => j.spec.id === app && isActive(j));
export const cid = (id: string) => { let h = 2166136261; let out = ""; for (let k = 0; k < 2; k++) { for (const c of id + k) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; out += h.toString(16).padStart(8, "0"); } return out.slice(0, 12); };
/** Sample log lines for the Docker app. */
export function sampleLogs(s: Software) {
  const t = (d: number) => new Date(s.since + d).toISOString().slice(0, 19).replace("T", " ");
  return [`${t(0)}  starting ${s.name}`, ...Object.keys(s.env).map((k) => `${t(60)}  setting ${k} loaded`), ...s.mounts.map((m) => `${t(140)}  storage ready at ${m.path}`), ...s.ports.map((p) => `${t(900)}  listening on port ${p.port}`), `${t(1200)}  ready`, ...(s.running ? [] : [`${t(1500)}  stopped`])].join("\n");
}
