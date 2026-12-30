"use client";
import { Boxes, Container, Database, HardDriveDownload, Play, RotateCw, ScrollText, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { activeJob, askRemove, cid, isActive, power, removeVolume, sampleLogs, useEngine, type Software } from "@/lib/engine";
import { fmtDate, fmtSize } from "@/lib/fs";
import { useWin, useWM } from "@/lib/store";
import { SoftIcon } from "@/components/software";
import { AppShell, Btn, cx, Empty, Row, Sheet, TB } from "@/components/ui";

const ago = (t: number) => { const m = Math.max(0, Math.floor((Date.now() - t) / 6e4)); return m < 1 ? "just now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} days`; };
/** Sample load, steady per app with a little movement. */
function useLoad(s: Software[]) {
  const [n, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 2000); return () => clearInterval(t); }, []);
  return (x: Software) => { if (!x.running || !s.length) return { cpu: 0, mem: 0 }; const k = x.id.length * 7 + x.mb; return { cpu: 0.4 + (k % 40) / 10 + Math.abs(Math.sin(n / 2 + k)) * 2.5, mem: (60 + (k % 380) + Math.sin(n / 3 + k) * 6) * 1e6 }; };
}
export default function Docker() {
  const { compact, setTitle } = useWin(), { software, images, volumes, jobs } = useEngine(), open = useWM((w) => w.open), load = useLoad(software);
  const [view, setView] = useState("containers"), [detail, setDetail] = useState(true), [log, setLog] = useState<string | null>(null), [vol, setVol] = useState<string | null>(null);
  useEffect(() => setTitle("Docker"), [setTitle]);
  const go = (v: string) => { setView(v); setDetail(true); }, up = software.filter((s) => s.running), logs = software.find((s) => s.id === log), all = up.map(load), title = { containers: "Containers", images: "Images", volumes: "Volumes" }[view]!;
  const restart = (s: Software) => { power(s.id, false); setTimeout(() => power(s.id, true), 1200); };
  return (
    <AppShell className="docker" sideTitle="Docker" sideWidth={180} title={title} subtitle={view === "containers" ? `${up.length} of ${software.length} running` : `${view === "images" ? images.length : volumes.length} in total`} detail={detail} onBack={() => setDetail(false)}
      sidebar={<><Row icon={<Container size={17} />} active={!compact && view === "containers"} onClick={() => go("containers")} end={software.length}>Containers</Row><Row icon={<HardDriveDownload size={17} />} active={!compact && view === "images"} onClick={() => go("images")} end={images.length}>Images</Row><Row icon={<Database size={17} />} active={!compact && view === "volumes"} onClick={() => go("volumes")} end={volumes.length}>Volumes</Row></>}
      tools={<Btn onClick={() => open("store")}>App Store</Btn>}>
      <div className="scroll st-body">
        {view === "containers" && <>
          <ul className="facts"><li><small>Running</small><b>{up.length}</b></li><li><small>Processor</small><b>{all.reduce((n, l) => n + l.cpu, 0).toFixed(1)}%</b></li><li><small>Memory</small><b>{fmtSize(all.reduce((n, l) => n + l.mem, 0))}</b></li></ul>
          <div className="st-list">{software.map((s) => { const l = load(s), job = activeJob(jobs, s.id); return (
            <div className="ct" key={s.id}><SoftIcon of={s} size={40} /><div className="ct-main"><b className="truncate">{s.name}</b><small className="truncate"><i className={cx("led", s.running && "on")} />{job ? "Deleting…" : `${s.running ? "Up" : "Stopped"} ${ago(s.since)}`}</small><small className="truncate mono">{cid(s.id)} {s.image.replace(/^docker\.io\/(library\/)?/, "")}</small></div>
              <div className="ct-num"><span>{s.running ? l.cpu.toFixed(1) + "%" : "–"}<small>CPU</small></span><span>{s.running ? fmtSize(l.mem) : "–"}<small>Memory</small></span><span>{s.ports.map((p) => p.host).join(", ") || "–"}<small>Ports</small></span></div>
              <div className="tools"><TB label={s.running ? `Stop ${s.name}` : `Start ${s.name}`} disabled={!!job} onClick={() => power(s.id, !s.running)}>{s.running ? <Square size={15} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</TB><TB label={`Restart ${s.name}`} disabled={!s.running || !!job} onClick={() => restart(s)}><RotateCw size={16} /></TB><TB label={`Logs of ${s.name}`} onClick={() => setLog(s.id)}><ScrollText size={16} /></TB><TB label={`Delete ${s.name}`} disabled={!!job} onClick={() => askRemove(s.id)}><Trash2 size={16} /></TB></div></div>); })}</div>
          {!software.length && <Empty icon={<Boxes size={42} />} title="No containers"><p>Install something from the App Store and it appears here.</p><Btn primary onClick={() => open("store")}>Open App Store</Btn></Empty>}
          <p className="muted demo">Preview: load and logs are sample values until the server is connected.</p></>}
        {view === "images" && (images.length ? <div className="st-list">{images.map((i) => <div className="ct" key={i.ref}><div className="ct-main"><b className="truncate">{i.ref.replace(/^docker\.io\/(library\/)?/, "")}</b><small>{fmtSize(i.mb * 1e6)}, added {fmtDate(i.at)}</small></div><span className="tag">In use</span></div>)}</div> : <Empty title="No images"><p>Images are downloaded when you install an app.</p></Empty>)}
        {view === "volumes" && (volumes.length ? <div className="st-list">{volumes.map((x) => { const s = software.find((a) => a.id === x.app), busy = jobs.some((j) => j.spec.id === x.app && isActive(j)); return <div className="ct" key={x.name}><div className="ct-main"><b className="truncate">{x.name}</b><small>{fmtSize(x.mb * 1e6)}, {s ? `${s.name} ${x.path}` : "kept from a deleted app"}</small></div>{s ? <span className="tag">In use</span> : <TB label={`Delete ${x.name}`} disabled={busy} onClick={() => setVol(x.name)}><Trash2 size={16} /></TB>}</div>; })}</div> : <Empty title="No volumes"><p>Apps keep their settings and data in volumes.</p></Empty>)}
      </div>
      {logs && <Sheet title={`Logs of ${logs.name}`} onClose={() => setLog(null)}><pre className="logs" tabIndex={0}>{sampleLogs(logs)}</pre><div className="sheet-acts"><Btn primary onClick={() => setLog(null)}>Done</Btn></div></Sheet>}
      {vol && <Sheet title={`Delete ${vol}?`} onClose={() => setVol(null)}><p>The data in it is lost for good.</p><div className="sheet-acts"><Btn onClick={() => setVol(null)}>Cancel</Btn><Btn danger onClick={() => { removeVolume(vol); setVol(null); }}>Delete</Btn></div></Sheet>}
    </AppShell>
  );
}
