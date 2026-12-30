/**
 * Load figures for Monitor and Docker. Simulated: every value is a fixed function of time,
 * so history stays the same after a reload. When the server exists, replace `sample` and
 * `history` with its live and stored readings.
 */
import type { Software } from "./engine";

export const MEM_TOTAL = 16e9, CORES = 4;
export type Sample = { cpu: number; mem: number; rx: number; tx: number; read: number; write: number };
export type Metric = keyof Sample;
export type Point = { t: number; avg: Sample; max: Sample };
const KEYS: Metric[] = ["cpu", "mem", "rx", "tx", "read", "write"];

const rnd = (i: number, seed: number) => { let h = Math.imul(i ^ (seed * 374761393), 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** Smooth noise from 0 to 1 that changes over `period` milliseconds. */
const noise = (t: number, period: number, seed: number) => { const x = t / period, i = Math.floor(x), f = x - i, k = f * f * (3 - 2 * f); return rnd(i | 0, seed) * (1 - k) + rnd((i + 1) | 0, seed) * k; };
const S = 1000, M = 60 * S, H = 60 * M, bump = (h: number, at: number, w: number) => Math.exp(-(((h - at) / w) ** 2));

export function appLoad(s: Software, t: number) {
  // A stopped app shows its earlier load up to the moment it stopped.
  if (t < s.installed || (!s.running && t >= s.since)) return { cpu: 0, mem: 0 };
  const k = s.id.length * 7 + Math.round(s.mb);
  return { cpu: 0.4 + (k % 40) / 10 + noise(t, 9 * S, k) * 2.5, mem: (60 + (k % 380) + noise(t, 40 * S, k + 1) * 12) * 1e6 };
}
export function sample(t: number, apps: Software[]): Sample {
  const d = new Date(t), h = d.getHours() + d.getMinutes() / 60, weekend = d.getDay() % 6 === 0 ? 1.35 : 1;
  const busy = (0.08 + 0.85 * bump(h, 20.5, 2.6) + 0.35 * bump(h, 8, 1.5) + (weekend > 1 ? 0.3 * bump(h, 14, 3) : 0)) * weekend * (0.55 + 0.9 * noise(t, 3 * H, 1));
  const backup = h >= 2 && h < 3.6 ? Math.min(1, (h - 2) * 6, (3.6 - h) * 6) : 0;
  const quick = noise(t, 7 * S, 2), slow = noise(t, 4 * M, 3), spike = noise(t, 50 * S, 4) ** 7;
  let cpu = 3 + quick * 5 + busy * (10 + 24 * slow) + backup * (30 + 14 * slow) + spike * 32, mem = 1.9e9 + busy * 1.3e9 + slow * 0.25e9 + backup * 0.9e9;
  for (const a of apps) { const l = appLoad(a, t); cpu += l.cpu; mem += l.mem; }
  const rx = 9e4 + quick * 3e5 + busy * 9e6 * slow + spike * 5e7 + backup * (58e6 + 22e6 * slow), tx = 6e4 + quick * 2.5e5 + busy * 26e6 * (0.3 + slow);
  return { cpu: Math.min(98, cpu), mem: Math.min(MEM_TOTAL * 0.96, mem), rx, tx, read: tx * 1.05 + noise(t, 11 * S, 5) * 1.6e6, write: rx * 1.04 + noise(t, 13 * S, 6) * 1.1e6 };
}
export function cores(t: number, cpu: number) {
  const d = Array.from({ length: CORES }, (_, i) => noise(t, 6 * S, 20 + i) - 0.5), m = d.reduce((a, b) => a + b) / CORES;
  return d.map((x) => Math.max(0.5, Math.min(100, cpu + (x - m) * Math.min(cpu, 100 - cpu) * 1.1)));
}
export const driveTemp = (t: number, i: number) => Math.round(33 + i * 0.7 + noise(t, 2 * H, 30 + i) * 4);

export const RANGES = {
  live: { label: "Live", step: 2 * S, n: 60, sub: 1, note: "The last 2 minutes" },
  hour: { label: "1 hour", step: M, n: 60, sub: 4, note: "Average for each minute" },
  day: { label: "24 hours", step: 15 * M, n: 96, sub: 10, note: "Average for each 15 minutes" },
  week: { label: "7 days", step: 2 * H, n: 84, sub: 16, note: "Average for each 2 hours" },
  month: { label: "30 days", step: 6 * H, n: 120, sub: 24, note: "Average for each 6 hours" },
} as const;
export type Range = keyof typeof RANGES;
export function history(range: Range, now: number, apps: Software[]): Point[] {
  const { step, n, sub } = RANGES[range], end = Math.floor(now / step) * step;
  return Array.from({ length: n }, (_, i) => {
    const t = end - (n - 1 - i) * step, avg = { cpu: 0, mem: 0, rx: 0, tx: 0, read: 0, write: 0 }, max = { ...avg };
    for (let k = 0; k < sub; k++) { const s = sample(t - (k * step) / sub, apps); for (const m of KEYS) { avg[m] += s[m] / sub; max[m] = Math.max(max[m], s[m]); } }
    return { t, avg, max };
  });
}
