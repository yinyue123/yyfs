"use client";
import { ChevronLeft, ChevronRight, Download, Heart, Images, Info, Minus, Plus, Trash2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isRemote } from "@/lib/nas";
import { baseName, chooseUpload, dirName, download, ext, fmtSize, kindOf, trash, useFileUrl, useFs, useNear, visible, type FNode } from "@/lib/fs";
import { toast, useFocused, useSettings, useWin } from "@/lib/store";
import { AppShell, Btn, cx, Empty, Row, TB } from "@/components/ui";

const useFav = create<{ ids: string[]; toggle: (id: string) => void }>()(persist((set) => ({ ids: [], toggle: (id) => set((s) => ({ ids: s.ids.includes(id) ? s.ids.filter((x) => x !== id) : [...s.ids, id] })) }), { name: "yyfs-favourites" }));
/* eslint-disable @next/next/no-img-element */
function Thumb({ n, onOpen, fav }: { n: FNode; onOpen: () => void; fav: boolean }) {
  const ref = useRef<HTMLButtonElement>(null), url = useFileUrl(useNear(ref) ? n.path : null, 400);
  return <button type="button" ref={ref} className="ph" onClick={onOpen} aria-label={baseName(n.path)}>{url && <img src={url} alt="" loading="lazy" draggable={false} />}{fav && <Heart size={15} fill="currentColor" />}</button>;
}
function Viewer({ list, at, setAt, close }: { list: FNode[]; at: string; setAt: (id: string) => void; close: () => void }) {
  const i = Math.max(0, list.findIndex((n) => n.id === at)), n = list[i], focused = useFocused(), fav = useFav(), { mobile } = useWin();
  // From the NAS comes a smaller version; the original only when asked for.
  const canSmall = isRemote() && !!n && !["svg", "gif", "heic", "heif"].includes(ext(n.path)), [full, setFull] = useState<string | null>(null), isFull = full === n?.id;
  const small = useFileUrl(n?.path, 2048), orig = useFileUrl(canSmall && isFull ? n?.path : null), url = (isFull && orig) || small;
  const [info, setInfo] = useState(false), [zoom, setZoom] = useState(1), [dx, setDx] = useState(0), g = useRef<[number, number] | null>(null);
  const go = (d: number) => { const t = list[i + d]; if (t) { setAt(t.id); setZoom(1); } };
  useEffect(() => {
    if (!focused) return;
    const k = (e: KeyboardEvent) => { if ((e.target as HTMLElement).tagName === "INPUT") return; if (e.key === "ArrowLeft") go(-1); if (e.key === "ArrowRight") go(1); if (e.key === "Escape") close(); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  });
  if (!n) return null;
  return (
    <div className="viewer">
      <div className="viewer-bar" data-drag>
        <TB label="Close photo" onClick={close}>{mobile ? <ChevronLeft size={24} /> : <X size={19} />}</TB>
        <div className="bar-title"><strong className="truncate">{baseName(n.path).replace(/\.\w+$/, "")}</strong><small>{new Date(n.mtime).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}</small></div>
        <div className="tools">
          {!mobile && <><TB label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(Math.max(1, zoom / 1.4))}><Minus size={18} /></TB><TB label="Zoom in" onClick={() => setZoom(Math.min(5, zoom * 1.4))}><Plus size={18} /></TB></>}
          {canSmall && <Btn className="orig" disabled={isFull} onClick={() => setFull(n.id)}>{!isFull ? `Original (${fmtSize(n.size)})` : orig ? "Original" : "Loading…"}</Btn>}
          <TB label="Favorite" active={fav.ids.includes(n.id)} onClick={() => fav.toggle(n.id)}><Heart size={18} fill={fav.ids.includes(n.id) ? "currentColor" : "none"} /></TB>
          <TB label="Info" active={info} onClick={() => setInfo(!info)}><Info size={18} /></TB><TB label="Download" onClick={() => void download(n.path)}><Download size={18} /></TB>
          <TB label="Move to Trash" onClick={() => { const next = list[i + 1] ?? list[i - 1]; const e = trash(n.path); if (e) return toast(e); if (next) setAt(next.id); else close(); }}><Trash2 size={18} /></TB>
        </div>
      </div>
      <div className={cx("stage", zoom > 1 && "zoomed")} onDoubleClick={() => setZoom(zoom > 1 ? 1 : 2.2)} onTouchStart={(e) => { if (zoom === 1 && e.touches.length === 1) g.current = [e.touches[0].clientX, 0]; }} onTouchMove={(e) => { if (g.current) { g.current[1] = e.touches[0].clientX - g.current[0]; setDx(g.current[1]); } }} onTouchEnd={() => { const d = g.current?.[1] ?? 0; g.current = null; setDx(0); if (Math.abs(d) > 60) go(d > 0 ? -1 : 1); }}>
        {url && <img key={n.id} src={url} alt={baseName(n.path)} draggable={false} style={zoom > 1 ? { width: zoom * 100 + "%", maxWidth: "none", maxHeight: "none" } : { transform: dx ? `translateX(${dx}px)` : undefined }} />}
        {!mobile && i > 0 && <button type="button" className="nav l" aria-label="Previous photo" onClick={() => go(-1)}><ChevronLeft /></button>}{!mobile && i < list.length - 1 && <button type="button" className="nav r" aria-label="Next photo" onClick={() => go(1)}><ChevronRight /></button>}
        {info && <dl className="kv viewer-info"><dt>Name</dt><dd>{baseName(n.path)}</dd><dt>Size</dt><dd>{fmtSize(n.size)}</dd><dt>Folder</dt><dd>{dirName(n.path)}</dd></dl>}
      </div>
      <Strip list={list} at={n.id} setAt={(x) => { setAt(x); setZoom(1); }} />
    </div>
  );
}
function StripImg({ n, on, go }: { n: FNode; on: boolean; go: () => void }) {
  const ref = useRef<HTMLButtonElement>(null), url = useFileUrl(useNear(ref) ? n.path : null, 400);
  useEffect(() => { const e = ref.current, p = e?.parentElement; if (on && e && p) p.scrollTo({ left: e.offsetLeft - p.clientWidth / 2 + 20, behavior: "smooth" }); }, [on]);
  return <button type="button" ref={ref} className={cx(on && "on")} onClick={go} aria-label={baseName(n.path)} aria-current={on}>{url && <img src={url} alt="" loading="lazy" />}</button>;
}
const Strip = ({ list, at, setAt }: { list: FNode[]; at: string; setAt: (id: string) => void }) => <div className="strip">{list.map((n) => <StripImg key={n.id} n={n} on={n.id === at} go={() => setAt(n.id)} />)}</div>;

export default function Photos() {
  const { compact, setTitle } = useWin(), nodes = useFs((s) => s.nodes), fav = useFav((s) => s.ids), accent = useSettings((s) => s.accent);
  const [view, setView] = useState("all"), [detail, setDetail] = useState(true), [size, setSize] = useState(170), [at, setAt] = useState<string | null>(null);
  const all = useMemo(() => Object.values(nodes).filter((n) => visible(n) && kindOf(n) === "image").sort((a, b) => b.mtime - a.mtime), [nodes]);
  const dirs = [...new Set(all.map((n) => dirName(n.path)))].sort();
  const list = view === "all" ? all : view === "fav" ? all.filter((n) => fav.includes(n.id)) : all.filter((n) => dirName(n.path) === view);
  const months = useMemo(() => { const m = new Map<string, FNode[]>(); for (const n of list) { const k = new Date(n.mtime).toLocaleDateString(undefined, { month: "long", year: "numeric" }); m.set(k, [...(m.get(k) ?? []), n]); } return [...m]; }, [list]);
  const name = view === "all" ? "Library" : view === "fav" ? "Favorites" : baseName(view);
  useEffect(() => setTitle("Photos"), [setTitle]);
  const pick = (v: string) => { setView(v); setDetail(true); setAt(null); };
  const upload = async () => { const p = await chooseUpload(view.startsWith("/") ? view : "/Photos", "image/*"); if (p.length) toast(`${p.length} ${p.length === 1 ? "photo" : "photos"} added`); };
  return (
    <div className="relative h-full" data-accent={accent}>
      <AppShell sideTitle="Albums" title={name} subtitle={`${list.length} ${list.length === 1 ? "photo" : "photos"}`} detail={detail} onBack={() => setDetail(false)} sideWidth={190}
        sidebar={<><Row icon={<Images size={17} />} active={!compact && view === "all"} onClick={() => pick("all")} end={all.length}>Library</Row><Row icon={<Heart size={17} />} active={!compact && view === "fav"} onClick={() => pick("fav")} end={all.filter((n) => fav.includes(n.id)).length}>Favorites</Row><h4>Folders</h4>{dirs.map((d) => <Row key={d} icon={<span className="dot" />} active={!compact && view === d} onClick={() => pick(d)} end={all.filter((n) => dirName(n.path) === d).length}>{baseName(d)}</Row>)}</>}
        tools={<>{!compact && <input type="range" min={100} max={300} value={size} onChange={(e) => setSize(+e.target.value)} aria-label="Thumbnail size" className="range w-24" />}<TB label="Upload photos" onClick={() => void upload()}><Upload size={18} /></TB></>}>
        <div className="scroll px-3 pb-6">
          {months.map(([m, ns]) => <section key={m}><h3 className="ph-month">{m}</h3><div className="ph-grid" style={{ gridTemplateColumns: compact ? "repeat(3, 1fr)" : `repeat(auto-fill, minmax(${size}px, 1fr))` }}>{ns.map((n) => <Thumb key={n.id} n={n} fav={fav.includes(n.id)} onOpen={() => setAt(n.id)} />)}</div></section>)}
          {!list.length && <Empty icon={view === "fav" ? <Heart size={40} /> : <Images size={40} />} title={view === "fav" ? "No favorites yet" : "No photos here"}><p>{view === "fav" ? "Open a photo and tap the heart to keep it here." : "Upload some photos to start your library."}</p>{view !== "fav" && <Btn primary onClick={() => void upload()}>Upload photos</Btn>}</Empty>}
        </div>
      </AppShell>
      {at && list.length > 0 && <Viewer list={list} at={at} setAt={setAt} close={() => setAt(null)} />}
    </div>
  );
}
