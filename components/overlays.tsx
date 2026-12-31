"use client";
import { Check, Circle, FileSearch, Layers, Monitor, Moon, PictureInPicture2, Search, Settings, Sun } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { APPS, APP_IDS, type AppId } from "@/apps/meta";
import { baseName, dirName, ext, fmtDate, fmtSize, kindOf, useFs, visible } from "@/lib/fs";
import { openPath } from "@/lib/open";
import { isRemote, useCanUse } from "@/lib/nas";
import { LineInfo } from "./Connection";
import { ACCENTS, useDark, usePool, useSettings, useViewport, useWM, WALLPAPERS } from "@/lib/store";
import { AppIcon, FileIcon } from "./icons";
import { SoftIcon } from "./software";
import { openSoftware, useEngine } from "@/lib/engine";
import { Btn, cx, Switch } from "./ui";

export function ContextMenu() {
  const menu = useWM((s) => s.menu), ref = useRef<HTMLDivElement>(null), v = useViewport();
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ left: Math.max(6, Math.min(menu.x, v.w - r.width - 6)), top: menu.y + r.height > v.h - 6 ? Math.max(6, menu.y - r.height) : menu.y });
    ref.current.focus();
  }, [menu, v]);
  if (!menu) return null;
  const close = () => useWM.setState({ menu: null });
  const step = (d: number) => { const b = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], i = b.indexOf(document.activeElement as HTMLButtonElement); b.at((i + d + (i < 0 && d < 0 ? 1 : 0)) % b.length)?.focus(); };
  return (
    <>
      <div className="menu-back" onPointerDown={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="menu" role="menu" ref={ref} tabIndex={-1} style={pos} onKeyDown={(e) => { if (e.key === "Escape") close(); if (e.key === "ArrowDown") { e.preventDefault(); step(1); } if (e.key === "ArrowUp") { e.preventDefault(); step(-1); } }}>
        {menu.items.map((it, i) => it === "-" ? <hr key={i} /> : (
          <button type="button" role="menuitem" key={i} disabled={it.disabled} className={cx(it.danger && "danger")} onClick={() => { close(); it.onClick?.(); }}><i>{it.checked && <Check size={13} strokeWidth={3} />}</i><span className="truncate">{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}</button>
        ))}
      </div>
    </>
  );
}

export function Spotlight() {
  const nodes = useFs((s) => s.nodes), open = useWM((s) => s.open), [q, setQ] = useState(""), [sel, setSel] = useState(0);
  const close = () => useWM.setState({ spotlight: false });
  const software = useEngine((s) => s.software), can = useCanUse();
  const res = useMemo(() => {
    const t = q.trim().toLowerCase();
    const apps = APP_IDS.filter((a) => can(a) && (APPS[a].name + " " + (APPS[a].keywords ?? "")).toLowerCase().includes(t)).map((a) => ({ key: a, app: a as AppId, name: APPS[a].name, sub: "App", go: () => open(a) }));
    if (!t) return apps.slice(0, 6);
    const mine = software.filter((s) => s.name.toLowerCase().includes(t)).map((s) => ({ key: "sw" + s.id, soft: s, name: s.name, sub: "Installed", go: () => openSoftware(s.id) }));
    const files = Object.values(nodes).filter((n) => visible(n) && baseName(n.path).toLowerCase().includes(t)).slice(0, 12).map((n) => ({ key: n.path, node: n, name: baseName(n.path), sub: dirName(n.path).slice(1) || "Home", go: () => openPath(n.path) }));
    return [...apps.slice(0, 5), ...mine, ...files];
  }, [q, nodes, open, software, can]);
  const go = (i: number) => { close(); res[i]?.go(); };
  return (
    <div className="spot-back" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="spot" role="dialog" aria-label="Search">
        <label><Search size={21} /><input autoFocus value={q} placeholder="Search apps and files" aria-label="Search apps and files" onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => { if (e.key === "Escape") close(); if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(res.length - 1, s + 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); } if (e.key === "Enter" && !e.nativeEvent.isComposing) go(sel); }} /></label>
        <div className="spot-res">
          {res.map((r, i) => <button type="button" key={r.key} className={cx(i === sel && "on")} onPointerMove={() => setSel(i)} onClick={() => go(i)}>{"app" in r ? <AppIcon id={r.app} size={32} /> : "soft" in r ? <SoftIcon of={r.soft} size={32} /> : <FileIcon node={r.node} size={32} />}<b className="truncate">{r.name}</b><small className="truncate">{r.sub}</small></button>)}
          {!res.length && <p><FileSearch size={18} />Nothing found for “{q}”</p>}
        </div>
      </div>
    </div>
  );
}

export function ControlCenter() {
  const POOL = usePool();
  const st = useSettings(), dark = useDark(), v = useViewport(), wm = useWM(), ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!ref.current?.contains(t) && !t.closest("[data-control]")) useWM.setState({ control: false }); };
    const k = (e: KeyboardEvent) => e.key === "Escape" && useWM.setState({ control: false });
    window.addEventListener("pointerdown", f); window.addEventListener("keydown", k);
    return () => { window.removeEventListener("pointerdown", f); window.removeEventListener("keydown", k); };
  }, []);
  return (
    <div className="cc" role="dialog" aria-label="Control Center" ref={ref}>
      {v.mobile && isRemote() && <button type="button" className="cc-line" onClick={() => { useWM.setState({ control: false }); wm.open("settings", { section: "network" }); }}><LineInfo alone /></button>}
      <div className="cc-tiles">
        <button type="button" aria-pressed={dark} onClick={() => st.set({ theme: dark ? "light" : "dark" })}><span>{dark ? <Moon size={18} /> : <Sun size={18} />}</span>{dark ? "Dark" : "Light"}</button>
        {v.mobile ? <button type="button" aria-pressed={st.ball} onClick={() => st.set({ ball: !st.ball })}><span><Circle size={18} /></span>Floating ball</button>
          : <button type="button" onClick={() => useWM.setState((s) => ({ control: false, expose: s.wins.some((w) => !w.min) }))}><span><Layers size={18} /></span>All windows</button>}
        {v.mobile ? <button type="button" onClick={wm.switcher} disabled={!wm.wins.length}><span><Layers size={18} /></span>All windows</button>
          : <button type="button" onClick={() => { useWM.setState({ control: false }); wm.showDesktop(); }}><span><Monitor size={18} /></span>Desktop</button>}
        <button type="button" onClick={() => wm.open("settings", { section: "appearance" })}><span><Settings size={18} /></span>Settings</button>
      </div>
      {!v.mobile && <div className="cc-row"><PictureInPicture2 size={16} />Magnify the Dock<Switch label="Magnify the Dock" on={st.magnify} onChange={(magnify) => st.set({ magnify })} /></div>}
      <div className="cc-accents" role="group" aria-label="Accent color">{(Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]).map((a) => <button type="button" key={a} aria-label={a} aria-pressed={st.accent === a} style={{ background: ACCENTS[a] }} onClick={() => st.set({ accent: a })} />)}</div>
      <div className="cc-walls">{WALLPAPERS.map(([id, n]) => <button type="button" key={id} aria-label={`${n} wallpaper`} aria-pressed={st.wallpaper === id} style={{ backgroundImage: `url(/wallpapers/${id}.jpg)` }} onClick={() => st.set({ wallpaper: id })} />)}</div>
      <button type="button" className="cc-sto" onClick={() => wm.open("settings", { section: "storage" })}><span>{POOL.name}</span><small>{fmtSize(POOL.total - POOL.used)} free</small><i className="meter"><i style={{ width: (POOL.used / POOL.total) * 100 + "%" }} /></i></button>
    </div>
  );
}

export function FilePicker() {
  const pick = useWM((s) => s.pick), nodes = useFs((s) => s.nodes);
  if (!pick) return null;
  const done = (p: string | null) => { useWM.setState({ pick: null }); pick.resolve(p); };
  const files = Object.values(nodes).filter((n) => visible(n) && !n.dir && pick.exts.includes(ext(n.path))).sort((a, b) => b.mtime - a.mtime);
  return (
    <div className="spot-back" onPointerDown={(e) => e.target === e.currentTarget && done(null)} onKeyDown={(e) => e.key === "Escape" && done(null)}>
      <div className="spot picker" role="dialog" aria-label={pick.title}>
        <header><h3>{pick.title}</h3><Btn autoFocus onClick={() => done(null)}>Cancel</Btn></header>
        <div className="spot-res">{files.map((n) => <button type="button" key={n.path} onClick={() => done(n.path)}><FileIcon node={n} size={34} /><b className="truncate">{baseName(n.path)}</b><small>{dirName(n.path).slice(1) || "Home"}, {fmtDate(n.mtime)}</small></button>)}
          {!files.length && <p>No matching files. Upload one in Files first ({[...new Set(pick.exts.map((e) => kindOf({ path: "a." + e, dir: false })))].join(", ")}).</p>}</div>
      </div>
    </div>
  );
}
