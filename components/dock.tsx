"use client";
import { useEffect, useRef, useState } from "react";
import { APPS, type AppId } from "@/apps/meta";
import { FIXED, nameOf, pinItem, setPinned, softOf, usePinned, winKey } from "@/lib/dock";
import { openSoftware, useEngine } from "@/lib/engine";
import { emptyTrash, listDir, TRASH, useFs } from "@/lib/fs";
import { showMenu, useSettings, useViewport, useWM, type MenuItem } from "@/lib/store";
import { AppIcon } from "./icons";
import { DockProgress, PinIcon } from "./software";
import { cx } from "./ui";

type Drag = { id: string; x: number; y: number; at: number; out: boolean };

/** Files, Launchpad and Trash stay put. Between them are the chosen apps, then any other app that is open. */
export function Dock() {
  const wm = useWM(), st = useSettings(), v = useViewport(), nodes = useFs((s) => s.nodes), software = useEngine((s) => s.software), pinned = usePinned("dock");
  const full = listDir(nodes, TRASH).length > 0, [near, setNear] = useState(false), [drag, setDrag] = useState<Drag | null>(null);
  const refs = useRef(new Map<string, HTMLElement>()), bar = useRef<HTMLDivElement>(null), moved = useRef(false);
  const open = [...new Set(wm.wins.map(winKey))].filter((id) => !pinned.includes(id) && !FIXED.includes(id) && nameOf(id, software));
  // While dragging, the list already shows where the icon will land.
  const others = pinned.filter((id) => id !== drag?.id), shown = drag && !drag.out ? [...others.slice(0, drag.at), drag.id, ...others.slice(drag.at)] : others, extra = open.filter((id) => id !== drag?.id);
  const count = FIXED.length + shown.length + extra.length + 1, size = Math.min(st.dockSize, (v.w - 90) / count - 5);
  const wave = (x: number | null) => refs.current.forEach((el) => {
    let s = size;
    if (x !== null && st.magnify) { const r = el.getBoundingClientRect(), d = Math.abs(x - r.left - r.width / 2), R = size * 2.6; if (d < R) s = size * (1 + 0.55 * (0.5 + 0.5 * Math.cos((Math.PI * d) / R))); }
    el.style.width = el.style.height = s + "px";
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => wave(null), [size, !!drag]);
  useEffect(() => {
    if (!st.autoHide) return;
    const f = (e: PointerEvent) => setNear((n) => e.clientY > innerHeight - (n ? st.dockSize + 40 : 6));
    window.addEventListener("pointermove", f); window.addEventListener("pointerdown", f);
    return () => { window.removeEventListener("pointermove", f); window.removeEventListener("pointerdown", f); };
  }, [st.autoHide, st.dockSize]);

  const grab = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY, rest = pinned.filter((p) => p !== id), was = pinned.includes(id);
    let now: Drag | null = null;
    moved.current = false;
    const move = (ev: PointerEvent) => {
      if (!now && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 7) return;
      moved.current = true;
      const at = rest.filter((p) => { const r = refs.current.get(p)?.getBoundingClientRect(); return r && r.left + r.width / 2 < ev.clientX; }).length;
      now = { id, x: ev.clientX, y: ev.clientY, at, out: ev.clientY < bar.current!.getBoundingClientRect().top - 50 };
      setDrag(now);
    };
    const end = (ev?: Event) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", key, true);
      document.body.classList.remove("dragging");
      if (now && ev) { if (!now.out) setPinned("dock", [...rest.slice(0, now.at), id, ...rest.slice(now.at)]); else if (was) setPinned("dock", rest); }
      setDrag(null);
      // The click that follows a drag must not open the app.
      setTimeout(() => (moved.current = false), 0);
    };
    const cancel = () => end(), key = (ev: KeyboardEvent) => { if (ev.key === "Escape" && now) { ev.stopPropagation(); end(); moved.current = true; } };
    document.body.classList.add("dragging");
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", cancel); window.addEventListener("keydown", key, true);
  };
  const click = (id: string) => {
    if (moved.current) return;
    if (id === "launchpad") return useWM.setState((s) => ({ launchpad: !s.launchpad, expose: false }));
    if (id === "trash") return wm.open("files", { path: TRASH });
    const mine = wm.wins.filter((w) => winKey(w) === id), soft = softOf(id, software);
    // Clicking the front app's icon again brings back all of its windows.
    if (mine.length > 1 && mine.some((w) => w.id === wm.focused)) return useWM.setState({ expose: true });
    if (soft) openSoftware(soft.id); else wm.open(id as AppId);
  };
  const menu = (id: string): MenuItem[] => {
    if (id === "launchpad") return [{ label: "Show Apps", onClick: () => useWM.setState({ launchpad: true }) }, { label: "Dock Settings…", onClick: () => wm.open("settings", { section: "dock" }) }];
    if (id === "trash") return [{ label: "Open", onClick: () => wm.open("files", { path: TRASH }) }, { label: "Empty Trash", disabled: !full, danger: true, onClick: emptyTrash }];
    const mine = wm.wins.filter((w) => winKey(w) === id), soft = softOf(id, software);
    return [...mine.map((w): MenuItem => ({ label: w.title || nameOf(id, software), checked: w.id === wm.focused, onClick: () => wm.focus(w.id) })), ...(mine.length ? ["-" as const] : []),
      soft ? { label: "Open", onClick: () => openSoftware(soft.id) } : { label: mine.length ? "New Window" : "Open", disabled: mine.length > 0 && APPS[id as AppId].single, onClick: () => wm.open(id as AppId, {}, true) },
      pinItem(id), { label: "Dock Settings…", onClick: () => wm.open("settings", { section: "dock" }) }, ...(mine.length ? ["-" as const, { label: "Quit", onClick: () => mine.forEach((w) => void wm.close(w.id)) }] : [])];
  };
  const item = (id: string) => {
    const label = id === "launchpad" ? "Launchpad" : id === "trash" ? "Trash" : nameOf(id, software), loose = id !== "trash" && !FIXED.includes(id);
    return (
      <button type="button" key={id} className={cx("dock-item", drag?.id === id && "held")} ref={(el) => { if (el) refs.current.set(id, el); else refs.current.delete(id); }} style={{ width: size, height: size }} aria-label={label}
        onPointerDown={loose ? (e) => grab(id, e) : undefined} onClick={() => click(id)} onContextMenu={(e) => showMenu(e, menu(id))}>
        {id === "trash" || id === "launchpad" ? <AppIcon id={id === "trash" && full ? "trashfull" : id} /> : <PinIcon id={id} />}{id === "store" && <DockProgress />}<span className="tip">{label}</span>{wm.wins.some((w) => winKey(w) === id) && <i />}
      </button>
    );
  };
  return (
    <div className={cx("dock-wrap", st.autoHide && !near && !drag && "away")}>
      <div className="dock" ref={bar} style={{ height: size + 18 }} onPointerMove={(e) => e.pointerType === "mouse" && !drag && wave(e.clientX)} onPointerLeave={() => wave(null)}>
        {FIXED.map(item)}{shown.map(item)}{extra.length > 0 && <><hr />{extra.map(item)}</>}<hr />{item("trash")}
      </div>
      {drag && <div className="dock-ghost" style={{ left: drag.x - size / 2, top: drag.y - size / 2, width: size }}><PinIcon id={drag.id} />{drag.out && pinned.includes(drag.id) && <span>Remove</span>}</div>}
    </div>
  );
}
