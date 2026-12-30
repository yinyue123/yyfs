"use client";
import { Aperture, Box, ChartColumn, Cloud, Database, Download, FileText, GitBranch, Headphones, House, Activity, Music, NotebookPen, Pencil, RefreshCw, Rss, Tv, Wrench } from "lucide-react";
import { useState } from "react";
import type { AppId } from "@/apps/meta";
import { activeJob, askRemove, cancel, isActive, openSoftware, percent, power, remove, useEngine, type Job, type Tint } from "@/lib/engine";
import { pinItem, softOf } from "@/lib/dock";
import { showMenu, type Win } from "@/lib/store";
import { AppIcon } from "./icons";
import { Btn, Switch, useLongPress } from "./ui";

const GLYPH: Record<string, typeof Box> = { tv: Tv, music: Music, headphones: Headphones, aperture: Aperture, cloud: Cloud, refresh: RefreshCw, download: Download, file: FileText, note: NotebookPen, rss: Rss, pencil: Pencil, house: House, pulse: Activity, git: GitBranch, wrench: Wrench, chart: ChartColumn, database: Database, box: Box };
export function SoftIcon({ of, size = "100%", job }: { of: { icon: string; tint: Tint }; size?: number | string; job?: Job }) {
  const G = GLYPH[of.icon] ?? Box;
  return <span className="app-icon soft" style={{ width: size, height: size, background: `linear-gradient(180deg, ${of.tint[0]}, ${of.tint[1]})` }} aria-hidden><G color="#fff" strokeWidth={1.9} />{job && <span className="pie" style={{ "--p": percent(job) + "%" } as React.CSSProperties} />}</span>;
}
/** Icon for any open window, including ones that show installed software. */
export function WinIcon({ win, size }: { win: Win; size: number }) {
  const s = useEngine((e) => (win.app === "web" ? e.software.find((x) => "app:" + x.id === win.args.path) : undefined));
  return s ? <SoftIcon of={s} size={size} /> : <AppIcon id={win.app} size={size} />;
}
/** Icon of a Dock entry, built in or installed. */
export function PinIcon({ id, size }: { id: string; size?: number }) {
  const s = useEngine((e) => softOf(id, e.software));
  return s ? <SoftIcon of={s} size={size} /> : <AppIcon id={id as AppId} size={size} />;
}
/** Installed software in the phone's bottom row. */
export function TraySoftware({ id }: { id: string }) {
  const s = useEngine((e) => softOf(id, e.software)), jobs = useEngine((e) => e.jobs);
  return s ? <Icon s={s} job={activeJob(jobs, s.id)} className="home-icon" /> : null;
}
export function Ring({ job, size = 30 }: { job: Job; size?: number }) {
  const p = percent(job), r = 13, c = 2 * Math.PI * r;
  return (
    <button type="button" className="p-ring" style={{ width: size, height: size }} disabled={job.kind === "remove"} aria-label={job.kind === "install" ? `Cancel installing ${job.spec.name}, ${p}% done` : `Deleting ${job.spec.name}`} title={job.kind === "install" ? "Cancel" : undefined} onClick={(e) => { e.stopPropagation(); cancel(job.id); }}>
      <svg viewBox="0 0 32 32" className={job.phase === "waiting" ? "spinning" : undefined}><circle cx="16" cy="16" r={r} /><circle cx="16" cy="16" r={r} className="bar-c" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(job.phase === "waiting" ? 0.2 : 0, p / 100))} />{job.kind === "install" && <rect x="12" y="12" width="8" height="8" rx="1.5" />}</svg>
    </button>
  );
}
export function DockProgress() {
  const jobs = useEngine((s) => s.jobs).filter((j) => isActive(j) && j.kind === "install");
  if (!jobs.length) return null;
  return <span className="dock-prog"><b style={{ width: jobs.reduce((n, j) => n + percent(j), 0) / jobs.length + "%" }} /></span>;
}
function Icon({ s, job, size, className }: { s: { id: string; name: string; icon: string; tint: Tint }; job?: Job; size?: number; className?: string }) {
  const sw = useEngine((e) => e.software.find((x) => x.id === s.id));
  const menu = (e: { clientX: number; clientY: number }) => showMenu(e, job ? [{ label: "Cancel", disabled: job.kind === "remove", onClick: () => cancel(job.id) }] : [{ label: "Open", disabled: !sw?.web, onClick: () => openSoftware(s.id) }, { label: sw?.running ? "Stop" : "Start", onClick: () => power(s.id, !sw?.running) }, pinItem("app:" + s.id), "-", { label: `Delete ${s.name}…`, danger: true, onClick: () => askRemove(s.id) }]);
  const press = useLongPress(menu);
  return <button type="button" className={className} aria-label={s.name} onClick={(e) => { if (job) e.stopPropagation(); else openSoftware(s.id); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); menu(e); }} {...press}><SoftIcon of={s} size={size} job={job} /><span className={job || sw?.running ? undefined : "dim"}>{job ? (job.kind === "remove" ? "Deleting…" : `${percent(job)}%`) : s.name}</span></button>;
}
/** Installed and installing software, for Launchpad and the phone home screen. */
export function SoftwareIcons({ query = "", size, className, hide = [] }: { query?: string; size?: number; className?: string; /** Entries already shown elsewhere. */ hide?: string[] }) {
  const { software, jobs } = useEngine(), hit = (n: string) => n.toLowerCase().includes(query.toLowerCase());
  const coming = jobs.filter((j) => isActive(j) && j.kind === "install");
  return <>{software.filter((s) => hit(s.name) && !hide.includes("app:" + s.id)).map((s) => <Icon key={s.id} s={s} job={activeJob(jobs, s.id)} size={size} className={className} />)}{coming.filter((j) => hit(j.spec.name)).map((j) => <Icon key={j.spec.id} s={j.spec} job={j} size={size} className={className} />)}</>;
}
export function RemoveDialog() {
  const s = useEngine((e) => e.software.find((x) => x.id === e.asking)), vols = useEngine((e) => e.volumes).filter((v) => v.app === s?.id), [data, setData] = useState(false);
  if (!s) return null;
  const close = () => { askRemove(null); setData(false); };
  return (
    <div className="alert-back" onPointerDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="alert" role="alertdialog" aria-label={`Delete ${s.name}?`}>
        <SoftIcon of={s} size={60} /><h3>Delete “{s.name}”?</h3>
        <p>{s.mounts.some((m) => m.share) ? "Files in your shared folders are not touched." : "The software is removed from this server."}</p>
        {vols.length > 0 && <label className="alert-opt"><span>Also delete its data<small>{data ? "Settings and content are lost for good." : "Kept, in case you install it again."}</small></span><Switch label="Also delete its data" on={data} onChange={setData} /></label>}
        <div><Btn autoFocus onClick={close}>Cancel</Btn><Btn className="solid-danger" onClick={() => { remove(s.id, data); close(); }}>Delete</Btn></div>
      </div>
    </div>
  );
}
