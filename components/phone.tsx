"use client";
import { BatteryFull, BatteryLow, BatteryMedium, HardDrive, Home, Layers, Search, Trash2, Wifi, WifiOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { APPS, type AppId } from "@/apps/meta";
import { pinItem, usePinned } from "@/lib/dock";
import { fmtSize } from "@/lib/fs";
import { useCanUse, useNas } from "@/lib/nas";
import { showMenu, usePool, useSettings, useViewport, useWM } from "@/lib/store";
import { LineIcon } from "./Connection";
import { useNow, useOnline, useTime } from "./desktop";
import { AppIcon } from "./icons";
import { SoftwareIcons, TraySoftware, WinIcon } from "./software";
import { cx, useLongPress } from "./ui";
import { byRecent, CARD, cardX } from "./window";

type Bat = { level: number; addEventListener: (e: string, f: () => void) => void };
function useBattery() {
  const [l, set] = useState<number | null>(null);
  useEffect(() => { (navigator as unknown as { getBattery?: () => Promise<Bat> }).getBattery?.().then((b) => { const f = () => set(b.level); f(); b.addEventListener("levelchange", f); }).catch(() => {}); }, []);
  return l;
}
export function StatusBar({ light }: { light: boolean }) {
  const time = useTime(useNow()), online = useOnline(), remote = useNas((s) => s.phase !== "probing" && s.phase !== "demo"), bat = useBattery();
  const B = bat === null ? null : bat > 0.7 ? BatteryFull : bat > 0.25 ? BatteryMedium : BatteryLow;
  return (
    <div className={cx("status", light && "light")}>
      <time>{time}</time>
      <button type="button" aria-label="Control Center" data-control onClick={() => useWM.setState((s) => ({ control: !s.control }))}>{remote ? <LineIcon size={20} /> : online ? <Wifi size={17} strokeWidth={2.4} /> : <WifiOff size={17} />}{B && <B size={23} />}</button>
    </div>
  );
}

const GRID: AppId[] = ["files", "mail", "photos", "terminal", "store", "news", "tips", "monitor", "docker", "movies", "downloads", "notes", "preview", "word", "excel", "ppt", "text", "code", "settings"];
function HomeIcon({ id, label = true }: { id: AppId; label?: boolean }) {
  const open = useWM((s) => s.open), n = useWM((s) => s.wins.filter((w) => w.app === id).length);
  const press = useLongPress((e) => showMenu(e, [{ label: `Open ${APPS[id].name}`, onClick: () => open(id) }, { label: "New window", disabled: !!APPS[id].single && n > 0, onClick: () => open(id, {}, true) }, pinItem(id), ...(n ? [{ label: "Close its windows", danger: true, onClick: () => useWM.getState().quit(id) }] : [])]));
  return <button type="button" className="home-icon" aria-label={APPS[id].name} onClick={() => open(id)} {...press}><AppIcon id={id} />{label && <span>{APPS[id].name}</span>}</button>;
}
export function HomeScreen() {
  const can = useCanUse(), tray = usePinned("tray"), POOL = usePool(), now = useNow(), timeZone = useSettings((s) => s.tz) || undefined, open = useWM((s) => s.open), away = useWM((s) => s.view !== "home"), used = POOL.used / POOL.total;
  return (
    <div className={cx("home", away && "away")} inert={away}>
      <div className="home-scroll"><div className="widgets">
        <button type="button" className="widget cal" onClick={() => open("notes")} aria-label="Date, opens Notes"><em>{now.toLocaleDateString(undefined, { weekday: "long", timeZone })}</em><b>{now.toLocaleDateString("en", { day: "numeric", timeZone })}</b><span>{now.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone })}</span></button>
        <button type="button" className="widget sto" onClick={() => open("settings", { section: "storage" })}><em><HardDrive size={15} />Storage</em><b>{fmtSize(POOL.total - POOL.used)}</b><span>free of {fmtSize(POOL.total)}</span><i className="meter"><i style={{ width: used * 100 + "%" }} /></i></button>
      </div>
      <div className="home-grid">{GRID.filter((id) => can(id) && !tray.includes(id)).map((id) => <HomeIcon key={id} id={id} />)}<SoftwareIcons className="home-icon" hide={tray} /></div></div>
      <button type="button" className="home-search" onClick={() => useWM.setState({ spotlight: true })}><Search size={14} />Search</button>
      <div className="tray">{tray.map((id) => (id.startsWith("app:") ? <TraySoftware key={id} id={id} /> : <HomeIcon key={id} id={id as AppId} label={false} />))}</div>
    </div>
  );
}

/** Bottom bar: swipe up a little for home, further for all windows. */
export function HomeBar() {
  const wm = useWM(), v = useViewport(), y0 = useRef<number | null>(null);
  if (wm.view !== "app") return null;
  return (
    <button type="button" className="homebar" aria-label="Go to home screen"
      onPointerDown={(e) => { y0.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (y0.current !== null) useWM.setState({ homeDy: Math.min(0, e.clientY - y0.current) }); }}
      onPointerUp={() => { const dy = wm.homeDy; y0.current = null; if (dy < -v.h * 0.28) wm.switcher(); else if (dy < -24) wm.home(); else useWM.setState({ homeDy: 0 }); }}
      onPointerCancel={() => { y0.current = null; useWM.setState({ homeDy: 0 }); }}
      onClick={(e) => { if (e.detail === 0) wm.home(); }}><i /></button>
  );
}

/** Gesture layer over the live window cards. */
export function Switcher() {
  const wm = useWM(), v = useViewport(), list = byRecent(wm.wins), n = list.length, step = v.w * (CARD + 0.06);
  const g = useRef<{ x: number; y: number; sx: number; axis: "" | "x" | "y"; id: string | null; t: number } | null>(null);
  const max = (n - 1) * step;
  useEffect(() => { if (wm.sx > max) useWM.setState({ sx: Math.max(0, max) }); }, [max, wm.sx]);
  const hit = (x: number, y: number) => {
    const h = v.h * CARD, top = (v.h - h) / 2 - 6;
    if (y < top - 50 || y > top + h) return null;
    for (let i = n - 1; i >= 0; i--) { const c = v.w / 2 + cardX(i, n, wm.sx, v.w); if (Math.abs(x - c) < (v.w * CARD) / 2) return list[i].id; }
    return null;
  };
  const end = (e: React.PointerEvent) => {
    const s = g.current; g.current = null;
    if (!s) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y, dt = Math.max(1, e.timeStamp - s.t);
    if (!s.axis) return s.id ? wm.focus(s.id) : wm.home();
    if (s.axis === "x") { const to = Math.round((s.sx + dx + (dx / dt) * 160) / step) * step; return useWM.setState({ sx: Math.round(Math.min(max, Math.max(0, to))) }); }
    if (s.id && (dy < -v.h * 0.16 || dy / dt < -0.6)) void wm.close(s.id);
    useWM.setState({ lift: null });
  };
  return (
    <div className="switcher" role="dialog" aria-label="Open windows"
      onPointerDown={(e) => { if ((e.target as HTMLElement).closest("button")) return; e.currentTarget.setPointerCapture(e.pointerId); g.current = { x: e.clientX, y: e.clientY, sx: wm.sx, axis: "", id: hit(e.clientX, e.clientY), t: e.timeStamp }; }}
      onPointerMove={(e) => {
        const s = g.current; if (!s) return;
        const dx = e.clientX - s.x, dy = e.clientY - s.y;
        if (!s.axis && Math.hypot(dx, dy) > 8) s.axis = Math.abs(dx) > Math.abs(dy) || !s.id ? "x" : "y";
        if (s.axis === "x") { let t = s.sx + dx; if (t < 0) t *= 0.35; if (t > max) t = max + (t - max) * 0.35; useWM.setState({ sx: Math.floor(t) + 0.5 }); }
        if (s.axis === "y" && s.id) useWM.setState({ lift: { id: s.id, dy: dy > 0 ? dy * 0.2 : dy } });
      }}
      onPointerUp={end} onPointerCancel={() => { g.current = null; useWM.setState({ lift: null, sx: Math.round(wm.sx / step) * step }); }}>
      {list.map((w, i) => {
        const x = v.w / 2 + cardX(i, n, wm.sx, v.w) - (v.w * CARD) / 2, lift = wm.lift?.id === w.id ? wm.lift.dy : 0;
        return (
          <div key={w.id} className={cx("card-head", (wm.lift || wm.sx % 1 !== 0) && "live")} style={{ width: v.w * CARD, transform: `translate(${x}px, ${(v.h * (1 - CARD)) / 2 - 52 + lift}px)` }}>
            <WinIcon win={w} size={30} /><span className="truncate">{w.title || APPS[w.app].name}</span>
            <button type="button" aria-label={`Close ${w.title || APPS[w.app].name}`} onClick={() => void wm.close(w.id)}><X size={16} strokeWidth={2.6} /></button>
          </div>
        );
      })}
      <button type="button" className="clear-all" onClick={wm.closeAll}><Trash2 size={15} />Close all</button>
    </div>
  );
}

export function FloatingBall() {
  const wm = useWM(), st = useSettings(), v = useViewport();
  const size = st.ballSize, minY = 60, maxY = v.h - size - 60;
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null), [idle, setIdle] = useState(false);
  const g = useRef<{ dx: number; dy: number; x0: number; y0: number; moved: boolean } | null>(null);
  useEffect(() => { if (drag || wm.ballOpen) return setIdle(false); const t = setTimeout(() => setIdle(true), 2600); return () => clearTimeout(t); }, [drag, wm.ballOpen, wm.view]);
  const rest = { x: st.ballPos.left ? 8 : v.w - size - 8, y: minY + st.ballPos.y * (maxY - minY) };
  const p = drag ?? rest;
  const act = (f: () => void) => () => { useWM.setState({ ballOpen: false }); f(); };
  const close = () => useWM.setState({ ballOpen: false });
  if (!st.ball) return null;
  return (
    <>
      {!wm.ballOpen && wm.view !== "switcher" && (
        <button type="button" className={cx("ball", drag && "live", idle && "idle")} style={{ width: size, height: size, transform: `translate(${p.x}px, ${p.y}px)` }} aria-label={`Window switcher, ${wm.wins.length} open`}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); g.current = { dx: e.clientX - p.x, dy: e.clientY - p.y, x0: e.clientX, y0: e.clientY, moved: false }; setIdle(false); }}
          onPointerMove={(e) => { const s = g.current; if (!s) return; if (!s.moved && Math.hypot(e.clientX - s.x0, e.clientY - s.y0) < 6) return; s.moved = true; setDrag({ x: e.clientX - s.dx, y: Math.min(maxY, Math.max(minY, e.clientY - s.dy)) }); }}
          onPointerUp={() => { const s = g.current; g.current = null; if (s?.moved && drag) { st.set({ ballPos: { left: drag.x + size / 2 < v.w / 2, y: (drag.y - minY) / Math.max(1, maxY - minY) } }); setDrag(null); } else if (s) useWM.setState({ ballOpen: true, control: false }); }}
          onPointerCancel={() => { g.current = null; setDrag(null); }} onClick={(e) => { if (e.detail === 0) useWM.setState({ ballOpen: true }); }}>
          <span><i /></span>{wm.wins.length > 0 && <em>{wm.wins.length}</em>}
        </button>
      )}
      {wm.ballOpen && (
        <div className="ball-back" onClick={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
          <div className="ball-panel" role="dialog" aria-label="Windows" style={{ transformOrigin: `${st.ballPos.left ? "0%" : "100%"} ${st.ballPos.y * 100}%` }}>
            <div className="ball-acts">
              <button type="button" autoFocus onClick={act(wm.home)}><span><Home size={24} /></span>Home</button>
              <button type="button" disabled={!wm.wins.length} onClick={act(wm.switcher)}><span><Layers size={24} /></span>Overview</button>
              <button type="button" onClick={act(() => useWM.setState({ spotlight: true }))}><span><Search size={24} /></span>Search</button>
              <button type="button" disabled={!wm.wins.length} onClick={act(wm.closeAll)}><span><Trash2 size={24} /></span>Close all</button>
            </div>
            <div className="ball-list">
              {byRecent(wm.wins).reverse().map((w) => (
                <div key={w.id} className={cx(w.id === wm.focused && wm.view === "app" && "on")}>
                  <button type="button" onClick={act(() => wm.focus(w.id))}><WinIcon win={w} size={38} /><span><b className="truncate">{w.title || APPS[w.app].name}</b>{w.title && w.title !== APPS[w.app].name && <small>{APPS[w.app].name}</small>}</span></button>
                  <button type="button" className="x" aria-label={`Close ${w.title || APPS[w.app].name}`} onClick={() => void wm.close(w.id)}><X size={18} strokeWidth={2.5} /></button>
                </div>
              ))}
              {!wm.wins.length && <p>No open windows</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
