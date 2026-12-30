"use client";
import { Search, SlidersHorizontal, Wifi, WifiOff } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { APPS, APP_IDS, type AppId } from "@/apps/meta";
import { pinItem } from "@/lib/dock";
import { isRemote, useCanUse, useNas } from "@/lib/nas";
import { showMenu, useSettings, useWM, type MenuItem } from "@/lib/store";
import { AppIcon } from "./icons";
import { SoftwareIcons } from "./software";
import { phaseLabel } from "./Connection";
import { cx } from "./ui";

export function useNow(ms = 1000) {
  const [now, set] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => set(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}
export const useTime = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: !useSettings((s) => s.clock24), timeZone: useSettings((s) => s.tz) || undefined });
export const useOnline = () => useSyncExternalStore((cb) => { addEventListener("online", cb); addEventListener("offline", cb); return () => { removeEventListener("online", cb); removeEventListener("offline", cb); }; }, () => navigator.onLine, () => true);

export function MenuBar() {
  const wm = useWM(), now = useNow(), time = useTime(now), browser = useOnline(), phase = useNas((s) => s.phase), path = useNas((s) => s.path), online = isRemote() ? phase === "online" : browser, link = isRemote() ? phaseLabel(phase, path) : online ? "Connected" : "Offline", tz = useSettings((s) => s.tz) || undefined;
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
        <button type="button" aria-label={link} title={link} onClick={() => wm.open("settings", { section: "network" })}>{online ? <Wifi size={16} /> : <WifiOff size={16} />}</button>
        <button type="button" aria-label="Search" title="Search (Ctrl K)" onClick={() => useWM.setState({ spotlight: true })}><Search size={15} /></button>
        <button type="button" aria-label="Control Center" onClick={() => useWM.setState((s) => ({ control: !s.control }))} data-control><SlidersHorizontal size={15} /></button>
        <button type="button" className="clock" onClick={() => useWM.setState((s) => ({ control: !s.control }))} data-control>{now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: tz })}&ensp;{time}</button>
      </div>
    </header>
  );
}

export function Launchpad() {
  const wm = useWM(), [q, setQ] = useState("");
  const can = useCanUse(), apps = APP_IDS.filter((a) => can(a) && (APPS[a].name + " " + (APPS[a].keywords ?? "")).toLowerCase().includes(q.toLowerCase()));
  const close = () => useWM.setState({ launchpad: false });
  return (
    <div className="launchpad" role="dialog" aria-label="Apps" onClick={close} onKeyDown={(e) => { if (e.key === "Escape") close(); if (e.key === "Enter" && apps[0] && (e.target as HTMLElement).tagName === "INPUT") wm.open(apps[0]); }}>
      <label className="searchf" onClick={(e) => e.stopPropagation()}><Search size={15} /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps" aria-label="Search apps" /></label>
      <div className="lp-grid">{apps.map((a) => <button type="button" key={a} onClick={() => wm.open(a)} onContextMenu={(e) => showMenu(e, [{ label: "Open", onClick: () => wm.open(a) }, pinItem(a)])}><AppIcon id={a} size={84} /><span>{APPS[a].name}</span></button>)}<SoftwareIcons query={q} size={84} /></div>
      {!apps.length && !!q && <p>No built-in apps match “{q}”.</p>}
    </div>
  );
}
