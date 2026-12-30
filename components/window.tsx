"use client";
import { Component, memo, Suspense, useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { APPS } from "@/apps/meta";
import { VIEWS } from "@/apps/views";
import { deskRect, showMenu, useSettings, useViewport, useWM, WinCtx, type Args, type Max, type Win } from "@/lib/store";
import { WinIcon } from "./software";
import { Btn, cx, Empty, Spinner } from "./ui";

class Boundary extends Component<{ children: ReactNode; app: string }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return <Empty title={`${this.props.app} stopped working`}><p>{this.state.err.message}</p><Btn primary onClick={() => this.setState({ err: null })}>Reopen</Btn></Empty>;
  }
}
const AppView = memo(function AppView({ app }: { app: Win["app"] }) {
  const View = VIEWS[app];
  return <Boundary app={APPS[app].name}><Suspense fallback={<div className="shell"><Spinner label={`Opening ${APPS[app].name}`} /></div>}><View /></Suspense></Boundary>;
});

export const dockSpace = (s: { dockSize: number; autoHide: boolean }) => (s.autoHide ? 0 : s.dockSize + 26);

/** Card positions for the phone switcher; the overlay in phone.tsx uses the same numbers. */
export const CARD = 0.7;
export const cardX = (i: number, n: number, sx: number, vw: number) => (i - (n - 1)) * vw * (CARD + 0.06) + sx;
export const byRecent = (wins: Win[]) => [...wins].sort((a, b) => a.z - b.z);

/** Tiles for the desktop window overview. */
function exposeTile(i: number, n: number, v: { w: number; h: number }, r: { w: number; h: number }) {
  const cols = Math.ceil(Math.sqrt(n * (v.w / v.h) * 0.75)), rows = Math.ceil(n / cols);
  const cw = (v.w - 80) / cols, ch = (v.h - 185) / rows, row = Math.floor(i / cols);
  const inRow = row === rows - 1 ? n - row * cols : cols;
  const s = Math.min((cw - 44) / r.w, (ch - 64) / r.h, 1);
  return { s, cx: v.w / 2 + ((i % cols) - (inRow - 1) / 2) * cw, cy: 40 + (row + 0.5) * ch };
}

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

export function WindowFrame({ win }: { win: Win }) {
  const v = useViewport(), wm = useWM(), st = useSettings();
  const [live, setLive] = useState(false);
  const [snap, setSnap] = useState<Max>(false);
  const last = useRef(0);
  const m = v.mobile, rect = m ? { x: 0, y: 0, w: v.w, h: v.h } : deskRect(win, v, dockSpace(st));
  const focused = wm.focused === win.id, patch = wm.patch;
  const compact = m || rect.w < 600;

  const setTitle = useCallback((title: string) => { if (useWM.getState().wins.find((w) => w.id === win.id)?.title !== title) patch(win.id, { title }); }, [patch, win.id]);
  const close = useCallback(() => void useWM.getState().close(win.id), [win.id]);
  const setArgs = useCallback((args: Args) => patch(win.id, { args }), [patch, win.id]);
  const ctx = useMemo(() => ({ id: win.id, args: win.args, mobile: m, compact, setTitle, close, setArgs }), [win.id, win.args, m, compact, setTitle, close, setArgs]);

  /* ----- placement ----- */
  const style: CSSProperties & Record<string, unknown> = { left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: win.z };
  let hidden = false, overview = false;
  if (m) {
    if (wm.view === "switcher") {
      const list = byRecent(wm.wins), i = list.findIndex((w) => w.id === win.id);
      const lift = wm.lift?.id === win.id ? wm.lift.dy : 0;
      style.transform = `translate(${cardX(i, list.length, wm.sx, v.w)}px, ${lift - 6}px) scale(${CARD})`;
      style.borderRadius = 44; overview = true;
    } else if (wm.view === "home" || !focused) {
      hidden = true;
      if (focused || !wm.focused) style.transform = "scale(.3)";
    } else if (wm.homeDy) {
      const t = Math.min(1, -wm.homeDy / v.h);
      style.transform = `translateY(${wm.homeDy * 0.5}px) scale(${1 - t * 0.55})`;
      style.borderRadius = 44;
    }
  } else if (win.min) {
    hidden = true;
    style.transform = `translate(${v.w / 2 - rect.x - rect.w / 2}px, ${v.h - 40 - rect.y - rect.h / 2}px) scale(.08)`;
  } else if (wm.expose) {
    const list = wm.wins.filter((w) => !w.min).sort((a, b) => a.id.localeCompare(b.id));
    const t = exposeTile(list.findIndex((w) => w.id === win.id), list.length, v, rect);
    style.transform = `translate(${t.cx - rect.x - rect.w / 2}px, ${t.cy - rect.y - rect.h / 2}px) scale(${t.s})`;
    overview = true;
  } else if (win.max) style.borderRadius = win.max === "full" ? 0 : 6;

  /* ----- move and resize ----- */
  const track = (e: React.PointerEvent, onMove: (dx: number, dy: number, ev: PointerEvent) => void, onEnd?: () => void) => {
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; setLive(true); document.body.classList.add("dragging"); }
      onMove(dx, dy, ev);
    };
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); document.body.classList.remove("dragging"); setLive(false); if (moved) onEnd?.(); };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  };
  const startDrag = (e: React.PointerEvent) => {
    const el = e.target as HTMLElement;
    if (m || e.button !== 0 || !el.closest("[data-drag]") || el.closest("button,input,select,textarea,a,label,.tools-row")) return;
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement && !el.contains(document.activeElement)) document.activeElement.blur();
    const now = Date.now();
    if (now - last.current < 320) { last.current = 0; return wm.setMax(win.id, win.max ? false : "full"); }
    last.current = now;
    let x0 = rect.x, target: Max = false;
    const wide = win.max ? win.w : rect.w;
    if (win.max) x0 = e.clientX - (wide * (e.clientX - rect.x)) / rect.w;
    track(e, (dx, dy, ev) => {
      patch(win.id, { x: x0 + dx, y: Math.max(28, rect.y + dy), max: false });
      target = ev.clientX <= 4 ? "left" : ev.clientX >= v.w - 5 ? "right" : ev.clientY <= 30 && dy < 0 ? "full" : false;
      setSnap(target);
    }, () => { setSnap(false); if (target) patch(win.id, { max: target, x: rect.x, y: rect.y }); });
  };
  const startResize = (dir: string) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); wm.focus(win.id);
    const r = rect;
    track(e, (dx, dy) => {
      const p = { x: r.x, y: r.y, w: r.w, h: r.h, max: false as Max };
      if (dir.includes("e")) p.w = Math.max(340, r.w + dx);
      if (dir.includes("s")) p.h = Math.max(240, r.h + dy);
      if (dir.includes("w")) { p.w = Math.max(340, r.w - dx); p.x = r.x + r.w - p.w; }
      if (dir.includes("n")) { const ny = Math.max(28, r.y + dy); p.h = Math.max(240, r.y + r.h - ny); p.y = r.y + r.h - p.h; }
      patch(win.id, p);
    });
  };
  const name = win.title || APPS[win.app].name;

  return (
    <WinCtx.Provider value={ctx}>
      {snap && <div className={cx("snap", snap)} />}
      <section
        className={cx("win", m && "phone", focused && "focused", hidden && "hidden", (live || wm.homeDy < 0 || (wm.view === "switcher" && (wm.lift || wm.sx % 1 !== 0))) && "live", overview && "overview")}
        style={style as CSSProperties} aria-label={name} aria-hidden={hidden} inert={hidden || overview}
        onPointerDownCapture={() => !m && !focused && wm.focus(win.id)} onPointerDown={startDrag} data-app={win.app}
      >
        <AppView app={win.app} />
        {!m && (
          <>
            <div className="lights">
              <button type="button" aria-label="Close" className="l-close" onClick={close}><svg viewBox="0 0 12 12"><path d="m3.5 3.5 5 5m0-5-5 5" /></svg></button>
              <button type="button" aria-label="Minimize" className="l-min" onClick={() => wm.minimize(win.id)}><svg viewBox="0 0 12 12"><path d="M2.8 6h6.4" /></svg></button>
              <button type="button" aria-label={win.max ? "Restore size" : "Zoom"} className="l-max" onClick={() => wm.setMax(win.id, win.max ? false : "full")}
                onContextMenu={(e) => showMenu(e, [{ label: "Left half", onClick: () => wm.setMax(win.id, "left") }, { label: "Right half", onClick: () => wm.setMax(win.id, "right") }, { label: "Fill screen", onClick: () => wm.setMax(win.id, "full") }])}><svg viewBox="0 0 12 12"><path d="M6 2.8v6.4M2.8 6h6.4" /></svg></button>
            </div>
          </>
        )}
      </section>
      {/* Outside the window element, whose rounded clipping would cut the corners off. */}
      {!m && !win.max && !hidden && !wm.expose && <div className="rz-box" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: win.z }}>{EDGES.map((d) => <i key={d} className={"rz rz-" + d} onPointerDown={startResize(d)} />)}</div>}
      {!m && wm.expose && !win.min && (
        <button type="button" className="expose-hit" onClick={() => wm.focus(win.id)}
          style={(() => { const list = wm.wins.filter((w) => !w.min).sort((a, b) => a.id.localeCompare(b.id)); const t = exposeTile(list.findIndex((w) => w.id === win.id), list.length, v, rect); return { left: t.cx - (rect.w * t.s) / 2, top: t.cy - (rect.h * t.s) / 2, width: rect.w * t.s, height: rect.h * t.s }; })()}>
          <span><WinIcon win={win} size={26} />{name}</span>
        </button>
      )}
    </WinCtx.Provider>
  );
}
