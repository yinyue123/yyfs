"use client";
import { Search, SlidersHorizontal, Wifi, WifiOff } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { APPS, APP_IDS, type AppId } from "@/apps/meta";
import { emptyTrash, listDir, TRASH, useFs } from "@/lib/fs";
import { showMenu, useSettings, useViewport, useWM, type MenuItem } from "@/lib/store";
import { AppIcon } from "./icons";
import { DockProgress, SoftwareIcons } from "./software";
import { cx } from "./ui";

export function useNow(ms = 1000) {
  const [now, set] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => set(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}
export const useTime = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: !useSettings((s) => s.clock24), timeZone: useSettings((s) => s.tz) || undefined });
export const useOnline = () => useSyncExternalStore((cb) => { addEventListener("online", cb); addEventListener("offline", cb); return () => { removeEventListener("online", cb); removeEventListener("offline", cb); }; }, () => navigator.onLine, () => true);

export function MenuBar() {
  const wm = useWM(), now = useNow(), time = useTime(now), online = useOnline(), tz = useSettings((s) => s.tz) || undefined;
  const win = wm.wins.find((w) => w.id === wm.focused), app: AppId = win?.app ?? "files", name = app === "web" ? win?.title ?? "Web App" : APPS[app].name;
  const [open, setOpen] = useState(-1);
  const sizing = (label: string, m: "full" | "left" | "right"): MenuItem => ({ label, disabled: !win, checked: win?.max === m, onClick: () => win && wm.setMax(win.id, m) });
  const menus: [React.ReactNode, MenuItem[], string][] = [
    [<svg key="l" viewBox="0 0 20 20" width="17" height="17" aria-hidden><rect x="2" y="3" width="16" height="6" rx="2" fill="currentColor" /><rect x="2" y="11" width="16" height="6" rx="2" fill="currentColor" /><circle cx="6" cy="6" r="1.3" fill="var(--logo-dot)" /><circle cx="6" cy="14" r="1.3" fill="var(--logo-dot)" /></svg>,
      [{ label: "About This NAS", onClick: () => wm.open("settings", { section: "about" }) }, "-", { label: "Settings…", onClick: () => wm.open("settings") }, { label: "Storage…", onClick: () => wm.open("settings", { section: "storage" }) }, "-", { label: "Close All Windows", disabled: !wm.wins.length, onClick: wm.closeAll }], "System menu"],
    [<b key="n">{name}</b>, [{ label: `Quit ${name}`, disabled: !win, onClick: () => wm.quit(app) }], name],
    ["File", [{ label: "New Window", disabled: app === "web" || (APPS[app].single && !!win), onClick: () => wm.open(app, {}, true) }, { label: "Close Window", hint: "Alt W", disabled: !win, onClick: () => win && wm.close(win.id) }], "File"],
    ["View", [{ label: "Show All Windows", hint: "F3", disabled: !wm.wins.some((w) => !w.min), onClick: () => useWM.setState({ expose: true }) }, { label: "Show Desktop", disabled: !wm.wins.length, onClick: wm.showDesktop }, "-", { label: "Toggle Full Screen", onClick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()) }], "View"],
    ["Window", [{ label: "Minimize", disabled: !win, onClick: () => win && wm.minimize(win.id) }, sizing("Fill Screen", "full"), sizing("Left Half", "left"), sizing("Right Half", "right"),
      ...(wm.wins.length ? ["-" as const] : []), ...wm.wins.map((w): MenuItem => ({ label: w.title || APPS[w.app].name, checked: w.id === wm.focused, onClick: () => wm.focus(w.id) }))], "Window"],
    ["Help", [{ label: "Tips", onClick: () => wm.open("tips") }, { label: "Keyboard Shortcuts", onClick: () => wm.open("tips", { section: "keys" }) }, "-", { label: "News and Guides", onClick: () => wm.open("news") }], "Help"],
  ];
  const drop = (i: number, el: HTMLElement) => { const r = el.getBoundingClientRect(); useWM.setState({ menu: { x: r.left, y: r.bottom + 1, items: menus[i][1] } }); setOpen(i); };
  useEffect(() => { if (!wm.menu) setOpen(-1); }, [wm.menu]);
  return (
    <header className="menubar" onContextMenu={(e) => e.preventDefault()}>
      <nav aria-label="Menu bar">
        {menus.map(([l, , label], i) => <button type="button" key={i} aria-label={label} aria-haspopup="menu" aria-expanded={open === i} onClick={(e) => (open === i ? useWM.setState({ menu: null }) : drop(i, e.currentTarget))} onPointerEnter={(e) => open >= 0 && open !== i && drop(i, e.currentTarget)}>{l}</button>)}
      </nav>
      <div>
        <button type="button" aria-label={online ? "Connected" : "Offline"} title={online ? "Connected" : "Offline"} onClick={() => wm.open("settings", { section: "network" })}>{online ? <Wifi size={16} /> : <WifiOff size={16} />}</button>
        <button type="button" aria-label="Search" title="Search (Ctrl K)" onClick={() => useWM.setState({ spotlight: true })}><Search size={15} /></button>
        <button type="button" aria-label="Control Center" onClick={() => useWM.setState((s) => ({ control: !s.control }))} data-control><SlidersHorizontal size={15} /></button>
        <button type="button" className="clock" onClick={() => useWM.setState((s) => ({ control: !s.control }))} data-control>{now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: tz })}&ensp;{time}</button>
      </div>
    </header>
  );
}

const DOCK: (AppId | "launchpad" | "trash" | "sep")[] = ["files", "launchpad", "store", "photos", "movies", "mail", "notes", "news", "sep", "word", "excel", "ppt", "preview", "sep", "text", "code", "terminal", "docker", "monitor", "settings", "sep", "trash"];

export function Dock() {
  const wm = useWM(), st = useSettings(), v = useViewport(), nodes = useFs((s) => s.nodes);
  const full = listDir(nodes, TRASH).length > 0;
  const size = Math.min(st.dockSize, (v.w - 60) / (DOCK.length + 0.5));
  const refs = useRef(new Map<string, HTMLElement>());
  const [near, setNear] = useState(false);
  const wave = (x: number | null) => refs.current.forEach((el) => {
    let s = size;
    if (x !== null && st.magnify) { const r = el.getBoundingClientRect(), d = Math.abs(x - r.left - r.width / 2), R = size * 2.6; if (d < R) s = size * (1 + 0.55 * (0.5 + 0.5 * Math.cos((Math.PI * d) / R))); }
    el.style.width = el.style.height = s + "px";
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => wave(null), [size]);
  useEffect(() => {
    if (!st.autoHide) return;
    const f = (e: PointerEvent) => setNear((n) => e.clientY > innerHeight - (n ? st.dockSize + 40 : 6));
    window.addEventListener("pointermove", f); window.addEventListener("pointerdown", f);
    return () => { window.removeEventListener("pointermove", f); window.removeEventListener("pointerdown", f); };
  }, [st.autoHide, st.dockSize]);
  const click = (id: AppId) => {
    const mine = wm.wins.filter((w) => w.app === id);
    // Clicking the front app's icon again brings back all of its windows.
    if (mine.length > 1 && mine.some((w) => w.id === wm.focused)) return useWM.setState({ expose: true });
    wm.open(id);
  };
  const menu = (id: AppId): MenuItem[] => {
    const mine = wm.wins.filter((w) => w.app === id);
    return [...mine.map((w): MenuItem => ({ label: w.title || APPS[id].name, checked: w.id === wm.focused, onClick: () => wm.focus(w.id) })), ...(mine.length ? ["-" as const] : []),
      { label: mine.length ? "New Window" : "Open", disabled: mine.length > 0 && APPS[id].single, onClick: () => wm.open(id, {}, true) }, ...(mine.length ? [{ label: "Quit", onClick: () => wm.quit(id) }] : [])];
  };
  return (
    <div className={cx("dock-wrap", st.autoHide && !near && "away")}>
      <div className="dock" style={{ height: size + 18 }} onPointerMove={(e) => e.pointerType === "mouse" && wave(e.clientX)} onPointerLeave={() => wave(null)}>
        {DOCK.map((id, i) => {
          if (id === "sep") return <hr key={i} />;
          const label = id === "launchpad" ? "Launchpad" : id === "trash" ? "Trash" : APPS[id].name;
          const running = wm.wins.some((w) => w.app === id);
          return (
            <button type="button" key={id} className="dock-item" ref={(el) => { if (el) refs.current.set(id, el); else refs.current.delete(id); }} style={{ width: size, height: size }} aria-label={label}
              onClick={() => (id === "launchpad" ? useWM.setState((s) => ({ launchpad: !s.launchpad, expose: false })) : id === "trash" ? wm.open("files", { path: TRASH }) : click(id))}
              onContextMenu={(e) => showMenu({ clientX: e.clientX, clientY: e.clientY, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() }, id === "launchpad" ? [{ label: "Show Apps", onClick: () => useWM.setState({ launchpad: true }) }] : id === "trash" ? [{ label: "Open", onClick: () => wm.open("files", { path: TRASH }) }, { label: "Empty Trash", disabled: !full, danger: true, onClick: emptyTrash }] : menu(id))}>
              <AppIcon id={id === "trash" && full ? "trashfull" : id} />{id === "store" && <DockProgress />}<span className="tip">{label}</span>{running && <i />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Launchpad() {
  const wm = useWM(), [q, setQ] = useState("");
  const apps = APP_IDS.filter((a) => (APPS[a].name + " " + (APPS[a].keywords ?? "")).toLowerCase().includes(q.toLowerCase()));
  const close = () => useWM.setState({ launchpad: false });
  return (
    <div className="launchpad" role="dialog" aria-label="Apps" onClick={close} onKeyDown={(e) => { if (e.key === "Escape") close(); if (e.key === "Enter" && apps[0] && (e.target as HTMLElement).tagName === "INPUT") wm.open(apps[0]); }}>
      <label className="searchf" onClick={(e) => e.stopPropagation()}><Search size={15} /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps" aria-label="Search apps" /></label>
      <div className="lp-grid">{apps.map((a) => <button type="button" key={a} onClick={() => wm.open(a)}><AppIcon id={a} size={84} /><span>{APPS[a].name}</span></button>)}<SoftwareIcons query={q} size={84} /></div>
      {!apps.length && !!q && <p>No built-in apps match “{q}”.</p>}
    </div>
  );
}
