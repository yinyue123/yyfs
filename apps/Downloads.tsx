"use client";
import { CirclePause, CirclePlay, FileUp, FolderOpen, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtSize } from "@/lib/fs";
import { addTorrent, call, torrents, type Torrent } from "@/lib/nas";
import { toast, useWM } from "@/lib/store";
import { AppShell, Btn, Empty, Spinner, TB } from "@/components/ui";

const left = (s: number) => (s < 60 ? "less than a minute" : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : "more than a day") + " left";
function status(t: Torrent) {
  if (t.error) return t.error;
  if (t.state === "looking") return `Looking for the contents, ${t.peers} connected`;
  const part = `${fmtSize(t.done)} of ${fmtSize(t.size)}`;
  if (t.state === "paused") return `Paused, ${part}`;
  if (t.state !== "loading") return `${t.state === "checking" ? "Checking" : "Waiting"}, ${part}`;
  return t.done >= t.size ? "Moving to Downloads" : `${part}, ${fmtSize(t.down)}/s${t.eta >= 0 ? ", " + left(t.eta) : t.peers ? "" : ", waiting for someone who has it"}`;
}

export default function Downloads() {
  const [list, setList] = useState<Torrent[]>(), [err, setErr] = useState(""), [text, setText] = useState(""), [busy, setBusy] = useState(false), [sure, setSure] = useState("");
  const open = useWM((s) => s.open), before = useRef<Torrent[]>([]), removed = useRef(new Set<string>()), pick = useRef<HTMLInputElement>(null);
  const refresh = useCallback(async () => {
    try {
      const now = await torrents();
      // Only a complete download leaves the list without being removed by hand.
      for (const t of before.current) if (!now.some((x) => x.id === t.id) && !removed.current.has(t.id)) toast(`${t.name} is in Downloads`);
      before.current = now; setList(now); setErr("");
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    let dead = false, timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => { await refresh(); if (!dead) timer = setTimeout(loop, 2000); };
    void loop();
    return () => { dead = true; clearTimeout(timer); };
  }, [refresh]);
  const add = async (from: string | Blob) => {
    setBusy(true);
    try { await addTorrent(from); setText(""); await refresh(); } catch (e) { toast((e as Error).message); }
    setBusy(false);
  };
  const act = async (what: "pause" | "resume" | "remove", t: Torrent) => {
    if (what === "remove") { if (sure !== t.id) return setSure(t.id); setSure(""); removed.current.add(t.id); }
    try { await call("bt." + what, { id: t.id }); } catch (e) { toast((e as Error).message); }
    void refresh();
  };
  return (
    <AppShell className="bt" title="Downloads" subtitle={list?.length ? `${list.length} in progress` : undefined}
      tools={<><TB label="Add a torrent file" disabled={busy} onClick={() => pick.current?.click()}><FileUp size={18} /></TB><TB label="Show the Downloads folder" onClick={() => open("files", { path: "/Downloads" })}><FolderOpen size={18} /></TB></>}>
      <div className="scroll p-5">
        <input ref={pick} type="file" accept=".torrent,application/x-bittorrent" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void add(f); }} />
        <form className="bt-add" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add(/^magnet:/i.test(text.trim()) ? text : "?"); }}>
          <input className="field" value={text} placeholder="Paste a magnet link" aria-label="Magnet link" autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} /><Btn primary type="submit" disabled={busy || !text.trim()}>Add</Btn>
        </form>
        {err ? <Empty title="Downloads are not available"><p>{err}</p></Empty> : !list ? <Spinner /> : !list.length ? <Empty title="Nothing is downloading"><p>Paste a magnet link, or add a torrent file. The NAS goes on when this window is closed.</p></Empty> :
          <div className="st-list">{list.map((t) => <div className="ct" key={t.id}>
            <div className="ct-main"><b className="truncate">{t.name}</b><span className="meter"><i style={{ width: (t.size ? (t.done / t.size) * 100 : 0) + "%" }} /></span><small>{status(t)}</small></div>
            {t.state === "paused" ? <TB label={`Resume ${t.name}`} onClick={() => void act("resume", t)}><CirclePlay size={20} /></TB> : <TB label={`Pause ${t.name}`} onClick={() => void act("pause", t)}><CirclePause size={20} /></TB>}
            {sure === t.id ? <Btn danger onClick={() => void act("remove", t)}>Really remove?</Btn> : <TB label={`Remove ${t.name}`} onClick={() => void act("remove", t)}><X size={20} /></TB>}
          </div>)}</div>}
        <p className="demo">While something downloads, its parts are also sent to others. That stops when it is complete.</p>
      </div>
    </AppShell>
  );
}
