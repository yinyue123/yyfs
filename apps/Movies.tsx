"use client";
import { ChevronLeft, Maximize, Pause, PictureInPicture2, Play, RotateCcw, RotateCw, Upload, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isRemote, movieInfo, type MovieInfo } from "@/lib/nas";
import { browserPlays, convert } from "@/lib/movie";
import { baseName, chooseUpload, fmtSize, kindOf, useFileUrl, useNear, useFs, visible, type FNode } from "@/lib/fs";
import { showMenu, toast, useFocused, useWin, useWM } from "@/lib/store";
import { AppShell, Btn, cx, Empty, TB } from "@/components/ui";

const usePos = create<{ pos: Record<string, [number, number]>; save: (id: string, t: number, d: number) => void }>()(persist((set) => ({ pos: {}, save: (id, t, d) => set((s) => ({ pos: { ...s.pos, [id]: [t, d] } })) }), { name: "yyfs-watching" }));
/** The highest resolution someone wants; 0 = the original. Kept, since it depends on the line and not on the movie. */
const useQuality = create<{ height: number }>()(persist(() => ({ height: 0 }), { name: "yyfs-quality" }));
const mmss = (t: number) => { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`; };
const nice = (n: FNode) => baseName(n.path).replace(/\.\w+$/, "");

function Card({ n, onPlay }: { n: FNode; onPlay: () => void }) {
  const box = useRef<HTMLButtonElement>(null), near = useNear(box), remote = isRemote(), url = useFileUrl(near ? n.path : null, 400), [len, setLen] = useState(0), p = usePos((s) => s.pos[n.id]);
  return (
    <button type="button" ref={box} className="mv" onClick={onPlay}>
      <span className="mv-art">{url && remote && /* eslint-disable-next-line @next/next/no-img-element */ <img src={url} alt="" />}{url && !remote && <video src={url + "#t=3"} preload="metadata" muted playsInline tabIndex={-1} onLoadedMetadata={(e) => setLen(e.currentTarget.duration)} />}<i><Play size={26} fill="currentColor" /></i>{p && p[0] > 1 && p[0] < p[1] - 1 && <em style={{ width: (p[0] / p[1]) * 100 + "%" }} />}</span>
      <b className="truncate">{nice(n)}</b><small>{len ? mmss(len) + ", " : ""}{fmtSize(n.size)}</small>
    </button>
  );
}
function Player({ n, close }: { n: FNode; close: () => void }) {
  // undefined: not known yet; null: nothing to convert with (sample files, or no FFmpeg)
  const [info, setInfo] = useState<MovieInfo | null | undefined>(isRemote() ? undefined : null), [refused, setRefused] = useState(false), [wait, setWait] = useState(true), want = useQuality((s) => s.height);
  const must = !!info && (refused || !browserPlays(info)), size = info ? Math.min(info.width, info.height) : 0;
  const height = !info ? 0 : must ? Math.min(want || 1080, size) : want < size ? want : 0; // 0 = the file itself
  const url = useFileUrl(info === undefined || height ? null : n.path), v = useRef<HTMLVideoElement>(null), box = useRef<HTMLDivElement>(null), focused = useFocused(), { mobile } = useWin(), visibleApp = useWM((s) => !s.wins.length || s.view !== "home");
  const [playing, setPlaying] = useState(false), [t, setT] = useState(0), [d, setD] = useState(0), [vol, setVol] = useState(1), [muted, setMuted] = useState(false), [rate, setRate] = useState(1), [show, setShow] = useState(true), [err, setErr] = useState("");
  const hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), save = usePos((s) => s.save), start = useRef(usePos.getState().pos[n.id]);
  const wake = () => { setShow(true); clearTimeout(hide.current); hide.current = setTimeout(() => setShow(false), 2600); };
  const toggle = () => { const e = v.current; if (!e) return; wake(); if (e.paused) void e.play().catch(() => {}); else e.pause(); };
  const seek = (x: number) => { const e = v.current; if (e && e.duration) { e.currentTime = Math.min(e.duration, Math.max(0, x)); setT(e.currentTime); wake(); } };
  useEffect(() => { const e = v.current; return () => { if (e?.duration) save(n.id, e.currentTime, e.duration); clearTimeout(hide.current); }; }, [n.id, save, url]);
  useEffect(() => { let dead = false; if (isRemote()) movieInfo(n.path).then((i) => { if (!dead) setInfo(i); }, () => { if (!dead) setInfo(null); }); return () => { dead = true; }; }, [n.path]);
  useEffect(() => {
    if (!height || !info || !v.current) return;
    return convert(v.current, { path: n.path, info, height, at: start.current?.[0] ?? 0, fail: setErr });
  }, [height, info, n.path]);
  /** Goes on at the same place with another picture size. */
  const paused = useRef(false);
  const keep = () => { const e = v.current; if (e?.duration) { start.current = [e.currentTime, e.duration]; paused.current = e.paused; } setWait(true); };
  const choose = (h: number) => { keep(); useQuality.setState({ height: h }); };
  const sizes = must ? [size, ...[1440, 1080, 720, 480, 360].filter((h) => h < size)] : [0, ...[1440, 1080, 720, 480, 360].filter((h) => h < size)];
  useEffect(() => { if (mobile && !visibleApp) v.current?.pause(); }, [mobile, visibleApp]);
  useEffect(() => {
    if (!focused) return;
    const k = (e: KeyboardEvent) => { const el = e.target as HTMLElement; if (/INPUT|TEXTAREA/.test(el.tagName) || el.isContentEditable) return; if (e.key === " " && el.tagName !== "BUTTON") { e.preventDefault(); toggle(); } if (e.key === "ArrowRight") seek((v.current?.currentTime ?? 0) + 5); if (e.key === "ArrowLeft") seek((v.current?.currentTime ?? 0) - 5); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  });
  const ui = show || !playing;
  return (
    <div ref={box} className={cx("player", !ui && "quiet")} onPointerMove={wake}>
      {(url || !!height) && <video ref={v} src={height ? undefined : url} playsInline onWaiting={() => setWait(true)} onPlaying={() => setWait(false)} onCanPlay={() => setWait(false)} autoPlay onClick={() => (mobile && !ui ? wake() : toggle())} onPlay={() => { setPlaying(true); wake(); }} onPause={() => { setPlaying(false); const e = v.current; if (e?.duration) save(n.id, e.currentTime, e.duration); }} onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} onError={() => { if (height) return; if (info && !refused) { keep(); setRefused(true); } else setErr("The browser doesn’t support its format. You can still download it from Files."); }}
        onLoadedMetadata={(e) => { const s = start.current; if (!height && info && !e.currentTarget.videoWidth) { setRefused(true); return; } e.currentTarget.playbackRate = rate; if (paused.current) e.currentTarget.pause(); setD(e.currentTarget.duration); if (s && s[0] > 1 && s[0] < s[1] - 1) e.currentTarget.currentTime = s[0]; }} />}
      {err && <Empty title="This video can’t be played here"><p>{err}</p></Empty>}
      {!err && wait && <span className="spin pl-wait" role="status" aria-label="Loading" />}
      <div className="pl-top" data-drag><TB label="Back to Movies" onClick={close}><ChevronLeft size={24} /></TB><strong className="truncate">{nice(n)}</strong></div>
      {!err && <div className="pl-ctl">
        <div className="pl-seek"><span>{mmss(t)}</span><input type="range" className="range" min={0} max={d || 1} step={0.05} value={t} onChange={(e) => seek(+e.target.value)} aria-label="Position" style={{ "--p": (t / (d || 1)) * 100 + "%" } as React.CSSProperties} /><span>-{mmss(d - t)}</span></div>
        <div className="pl-row">
          <div>{!mobile && <><TB label={muted ? "Unmute" : "Mute"} onClick={() => { const e = v.current!; e.muted = !e.muted; setMuted(e.muted); }}>{muted || !vol ? <VolumeX size={18} /> : <Volume2 size={18} />}</TB><input type="range" className="range w-20" min={0} max={1} step={0.02} value={muted ? 0 : vol} aria-label="Volume" style={{ "--p": (muted ? 0 : vol) * 100 + "%" } as React.CSSProperties} onChange={(e) => { const x = +e.target.value; v.current!.volume = x; v.current!.muted = false; setMuted(false); setVol(x); }} /></>}</div>
          <div><TB label="Back 10 seconds" onClick={() => seek(t - 10)}><RotateCcw size={21} /></TB><TB label={playing ? "Pause" : "Play"} className="tb play" onClick={toggle}>{playing ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" />}</TB><TB label="Forward 10 seconds" onClick={() => seek(t + 10)}><RotateCw size={21} /></TB></div>
          <div><TB label="Playback speed" onClick={(e) => showMenu(e, [0.5, 1, 1.25, 1.5, 2].map((r) => ({ label: r + "×", checked: r === rate, onClick: () => { v.current!.playbackRate = r; setRate(r); } })))}><span className="text-[13px] font-semibold">{rate}×</span></TB>
            {info && sizes.length > 1 && <TB label="Resolution" onClick={(e) => showMenu(e, sizes.map((h) => ({ label: h ? h + "p" : `Original (${size}p)`, checked: h === height, onClick: () => choose(h) })))}><span className="text-[13px] font-semibold">{height ? height + "p" : "Original"}</span></TB>}
            {typeof document !== "undefined" && document.pictureInPictureEnabled && <TB label="Picture in picture" onClick={() => (document.pictureInPictureElement ? document.exitPictureInPicture() : v.current?.requestPictureInPicture())?.catch(() => {})}><PictureInPicture2 size={18} /></TB>}
            <TB label="Full screen" onClick={() => { const e = v.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null; if (document.fullscreenElement) void document.exitFullscreen(); else if (box.current?.requestFullscreen) void box.current.requestFullscreen(); else e?.webkitEnterFullscreen?.(); }}><Maximize size={18} /></TB></div>
        </div>
      </div>}
    </div>
  );
}
export default function Movies() {
  const { args, setArgs, setTitle } = useWin(), nodes = useFs((s) => s.nodes);
  // the moving part of a Live Photo is not a movie
  const live = (p: string) => /^\/Photos\/.*\.mov$/i.test(p) && ["HEIC", "heic", "JPG", "jpg", "JPEG", "jpeg"].some((e) => nodes[p.replace(/\w+$/, e)]);
  const list = Object.values(nodes).filter((n) => visible(n) && kindOf(n) === "video" && !live(n.path)).sort((a, b) => b.mtime - a.mtime);
  const cur = args.path ? nodes[args.path] : undefined;
  useEffect(() => setTitle(cur ? nice(cur) : "Movies"), [cur, setTitle]);
  const upload = async () => { const p = await chooseUpload("/Movies", "video/*"); if (p.length) toast(`${p.length} added to Movies`); };
  if (cur) return <Player key={cur.id} n={cur} close={() => setArgs({})} />;
  return (
    <AppShell className="cinema" title="Movies" subtitle={`${list.length} ${list.length === 1 ? "title" : "titles"}`} tools={<TB label="Upload movies" onClick={() => void upload()}><Upload size={18} /></TB>}>
      <div className="scroll p-5"><div className="mv-grid">{list.map((n) => <Card key={n.id} n={n} onPlay={() => setArgs({ path: n.path })} />)}</div>
        {!list.length && <Empty title="No movies yet"><p>{isRemote() ? "Films in other formats are converted while you watch." : "MP4 and WebM files play best in the browser."}</p><Btn primary onClick={() => void upload()}>Upload movies</Btn></Empty>}</div>
    </AppShell>
  );
}
