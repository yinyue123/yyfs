"use client";
import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { APPS, type AppId } from "@/apps/meta";
import { moveListeners, notices } from "./fs";
import { poolOf, type Level } from "./mock";
import { isRemote, useNas } from "./nas";

/* ---------- viewport ---------- */
const MENUBAR = 28;
let vp = { w: 1280, h: 800, mobile: false };
const read = () => {
  const w = window.innerWidth, h = window.innerHeight;
  const mobile = w < 768 || (h < 500 && matchMedia("(pointer: coarse)").matches);
  if (vp.w !== w || vp.h !== h || vp.mobile !== mobile) vp = { w, h, mobile };
  return vp;
};
export const useViewport = () =>
  useSyncExternalStore((cb) => { window.addEventListener("resize", cb); return () => window.removeEventListener("resize", cb); }, read, () => vp);
export const viewport = () => read();

/* ---------- settings ---------- */
export const WALLPAPERS = [["tide", "Tide"], ["lagoon", "Lagoon"], ["ridge", "Ridge"], ["aurora", "Aurora"], ["dunes", "Dunes"], ["pines", "Pines"]] as const;
export const ACCENTS = { blue: "#0a7aff", purple: "#a550d8", pink: "#ee4c93", red: "#e5484d", orange: "#f07c1c", green: "#34a853", graphite: "#7b7f87" };
export const DOCK_DEFAULT = ["store", "photos", "movies", "downloads", "mail", "notes", "news", "word", "excel", "ppt", "preview", "text", "code", "terminal", "docker", "monitor", "settings"];
export const TRAY_DEFAULT = ["files", "mail", "terminal", "photos"];
type Settings = {
  theme: "auto" | "light" | "dark"; accent: keyof typeof ACCENTS; wallpaper: string;
  /** Apps kept in the desktop Dock and in the phone's bottom row. */
  dock: string[]; tray: string[]; dockSize: number; magnify: boolean; autoHide: boolean; clock24: boolean;
  ball: boolean; ballSize: number; ballPos: { left: boolean; y: number };
  serverName: string; services: Record<string, boolean>;
  /** Owner of the server. The password is never kept here. */
  fullName: string; user: string;
  /** IANA name; empty follows the browser. */
  tz: string; raid: Level;
  /** "new" until the setup assistant finishes, "again" when it is opened from Settings. */
  setup: "new" | "again" | "done"; setupStep: string;
  /** Guides kept in News, and tips already read. */
  saved: string[]; seen: string[];
  set: (p: Partial<Settings>) => void;
};
export const useSettings = create<Settings>()(persist((set) => ({
  theme: "auto", accent: "blue", wallpaper: "tide", dock: DOCK_DEFAULT, tray: TRAY_DEFAULT, dockSize: 54, magnify: true, autoHide: false, clock24: true,
  ball: true, ballSize: 54, ballPos: { left: false, y: 0.62 },
  serverName: "yyfs", services: { smb: true, nfs: false, webdav: true, ssh: false, dlna: false },
  fullName: "", user: "admin", tz: "", raid: "raid5", setup: "new", setupStep: "", saved: [], seen: [],
  set: (p) => set(p),
}), { name: "yyfs-settings" }));

export function usePool() {
  const raid = useSettings((s) => s.raid), total = useNas((s) => s.total), free = useNas((s) => s.free);
  return isRemote() ? { ...poolOf(raid), name: "NAS storage", level: "", total, used: total - free, usage: [], disks: [] } : poolOf(raid);
}

const sysDark = () => matchMedia("(prefers-color-scheme: dark)");
export function useDark() {
  const theme = useSettings((s) => s.theme);
  const sys = useSyncExternalStore((cb) => { const m = sysDark(); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); }, () => sysDark().matches, () => false);
  return theme === "auto" ? sys : theme === "dark";
}

/** Puts the chosen theme and accent on the page. */
export function useApplyTheme() {
  const dark = useDark(), accent = useSettings((s) => s.accent);
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); document.documentElement.style.colorScheme = dark ? "dark" : "light"; }, [dark]);
  useEffect(() => { document.documentElement.style.setProperty("--accent", ACCENTS[accent]); }, [accent]);
  return dark;
}

/* ---------- windows ---------- */
export type Args = { path?: string; section?: string };
export type Max = false | "full" | "left" | "right";
export type Win = { id: string; app: AppId; x: number; y: number; w: number; h: number; z: number; min: boolean; max: Max; args: Args; title?: string };
export type MenuItem = { label: string; onClick?: () => void; disabled?: boolean; checked?: boolean; danger?: boolean; hint?: string } | "-";
export type PickReq = { title: string; exts: string[]; resolve: (p: string | null) => void };

type WM = {
  wins: Win[]; focused: string | null; z: number;
  /** Phone only: what is on screen. */
  view: "home" | "app" | "switcher";
  expose: boolean; launchpad: boolean; spotlight: boolean; control: boolean; ballOpen: boolean;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  pick: PickReq | null;
  toast: { id: number; text: string } | null;
  /** Live gesture values for the phone switcher and home swipe. */
  sx: number; lift: { id: string; dy: number } | null; homeDy: number;
  open: (app: AppId, args?: Args, fresh?: boolean) => void;
  focus: (id: string) => void; close: (id: string) => Promise<void>; quit: (app: AppId) => void; closeAll: () => void;
  patch: (id: string, p: Partial<Win>) => void;
  setMax: (id: string, m: Max) => void; minimize: (id: string) => void;
  home: () => void; switcher: () => void; showDesktop: () => void;
};

/** Editors register here so unsaved work is written before their window goes away. */
export const closeHooks = new Map<string, () => Promise<unknown> | void>();
const closing = new Set<string>();
const topOf = (wins: Win[]) => wins.filter((w) => !w.min).sort((a, b) => b.z - a.z)[0];

export const useWM = create<WM>((set, get) => ({
  wins: [], focused: null, z: 1, view: "home", expose: false, launchpad: false, spotlight: false, control: false, ballOpen: false,
  menu: null, pick: null, toast: null, sx: 0, lift: null, homeDy: 0,
  open(app, args = {}, fresh) {
    const { wins } = get(), meta = APPS[app];
    const mine = wins.filter((w) => w.app === app).sort((a, b) => b.z - a.z);
    const hit = args.path ? mine.find((w) => w.args.path === args.path) ?? (meta.single ? mine[0] : undefined) : fresh && !meta.single ? undefined : mine[0];
    set({ launchpad: false, spotlight: false, expose: false, ballOpen: false, control: false });
    if (hit) {
      if (args.path || args.section) get().patch(hit.id, { args });
      return get().focus(hit.id);
    }
    const v = viewport(), n = wins.length % 7, z = get().z + 1;
    const w = Math.min(meta.w, v.w - 40), h = Math.min(meta.h, v.h - 130);
    const win: Win = { id: `w${Date.now().toString(36)}${z}`, app, w, h, z, min: false, max: false, args,
      x: Math.max(12, Math.round((v.w - w) / 2 - 80 + n * 28)), y: Math.max(MENUBAR + 10, Math.min(v.h - h - 92, Math.round((v.h - h) / 2 - 60 + n * 26))) };
    set({ wins: [...wins, win], focused: win.id, z, view: "app" });
  },
  focus(id) {
    const s = get(), w = s.wins.find((x) => x.id === id);
    if (!w) return;
    if (s.focused === id && !w.min && w.z === s.z && s.view === "app" && !s.expose) return;
    set({ z: s.z + 1, focused: id, view: "app", expose: false, ballOpen: false, homeDy: 0, wins: s.wins.map((x) => (x.id === id ? { ...x, z: s.z + 1, min: false } : x)) });
  },
  async close(id) {
    if (closing.has(id)) return;
    closing.add(id);
    try {
      const hook = closeHooks.get(id);
      if (hook) await Promise.race([hook(), new Promise((_, no) => setTimeout(() => no(new Error("timed out")), 8000))]);
    } catch (e) {
      closing.delete(id);
      set({ lift: null });
      const w = get().wins.find((x) => x.id === id);
      // Keep the window open rather than lose the edits; a second attempt closes it.
      closeHooks.delete(id);
      return toast(`${w?.title ?? "This window"} couldn’t be saved (${e instanceof Error ? e.message : "unknown error"}). Close it again to discard the changes.`);
    }
    closing.delete(id);
    closeHooks.delete(id);
    const s = get(), wins = s.wins.filter((w) => w.id !== id);
    set({ wins, lift: null, focused: s.focused === id ? topOf(wins)?.id ?? null : s.focused,
      view: wins.length === 0 ? "home" : s.view === "app" && s.focused === id && !s.ballOpen ? "home" : s.view, expose: s.expose && wins.length > 0 });
  },
  quit: (app) => get().wins.filter((w) => w.app === app).forEach((w) => void get().close(w.id)),
  closeAll: () => get().wins.forEach((w) => void get().close(w.id)),
  patch: (id, p) => set((s) => ({ wins: s.wins.map((w) => (w.id === id ? { ...w, ...p } : w)) })),
  setMax: (id, m) => { get().patch(id, { max: m }); get().focus(id); },
  minimize: (id) => set((s) => { const wins = s.wins.map((w) => (w.id === id ? { ...w, min: true } : w)); return { wins, focused: topOf(wins)?.id ?? null }; }),
  home: () => set({ view: "home", ballOpen: false, homeDy: 0, control: false, spotlight: false }),
  switcher: () => set((s) => ({ view: s.wins.length ? "switcher" : "home", sx: 0, ballOpen: false, homeDy: 0, control: false, spotlight: false })),
  showDesktop: () => set((s) => ({ wins: s.wins.map((w) => ({ ...w, min: true })), focused: null, expose: false })),
}));

moveListeners.add((from, to) => useWM.setState((s) => ({
  wins: s.wins.map((w) => (w.args.path === from || w.args.path?.startsWith(from + "/") ? { ...w, args: { ...w.args, path: to + w.args.path.slice(from.length) } } : w)),
})));

export const toast = (text: string) => {
  const id = Date.now();
  useWM.setState({ toast: { id, text } });
  setTimeout(() => useWM.getState().toast?.id === id && useWM.setState({ toast: null }), 5000);
};
notices.add(toast);
export const showMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, items: MenuItem[]) => {
  e.preventDefault?.(); e.stopPropagation?.();
  useWM.setState({ menu: { x: e.clientX, y: e.clientY, items } });
};
export const pickFile = (title: string, exts: string[]) => new Promise<string | null>((resolve) => useWM.setState({ pick: { title, exts, resolve } }));

/** Rectangle a window occupies on the desktop, kept reachable whatever the browser size. */
export function deskRect(w: Win, v: { w: number; h: number }, dock: number) {
  const H = v.h - MENUBAR - dock;
  if (w.max === "full") return { x: 0, y: MENUBAR, w: v.w, h: H };
  if (w.max) return { x: w.max === "left" ? 0 : Math.ceil(v.w / 2), y: MENUBAR, w: Math.floor(v.w / 2), h: H };
  const W = Math.min(w.w, v.w);
  return { w: W, h: Math.min(w.h, v.h - MENUBAR), x: Math.min(Math.max(w.x, 100 - W), v.w - 100), y: Math.min(Math.max(w.y, MENUBAR), v.h - 60) };
}

export type WinCtxT = { id: string; args: Args; mobile: boolean; compact: boolean; setTitle: (t: string) => void; close: () => void; setArgs: (a: Args) => void };
export const WinCtx = createContext<WinCtxT | null>(null);
export const useWin = () => useContext(WinCtx)!;
export const useFocused = () => { const { id } = useWin(); return useWM((s) => s.focused === id); };
