"use client";
import { Aperture, Bookmark, Box, Cloud, Code, Cpu, FileText, HardDrive, House, LayoutGrid, Lightbulb, Lock, Music, Network, Newspaper, Plug, Recycle, Server, ShieldCheck, SlidersHorizontal, Tv } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CATALOG } from "@/lib/catalog";
import { useEngine } from "@/lib/engine";
import { GUIDES, recommend, USES, type Block, type Guide, type Use } from "@/lib/guides";
import { useSettings, useWin, useWM } from "@/lib/store";
import { SoftIcon } from "@/components/software";
import { AppShell, Btn, cx, Empty, Row, SearchField, Segmented, TB } from "@/components/ui";

const ICON: Record<string, typeof Box> = { server: Server, drive: HardDrive, shield: ShieldCheck, cpu: Cpu, network: Network, plug: Plug, recycle: Recycle, tv: Tv, aperture: Aperture, cloud: Cloud, house: House, music: Music, file: FileText, code: Code, box: Box, lock: Lock };
const minutes = (g: Guide) => Math.max(1, Math.round(JSON.stringify(g.body).split(/\s+/).length / 200));
const Art = ({ g, className }: { g: Guide; className?: string }) => { const I = ICON[g.icon] ?? Box; return <span className={cx("nw-art", className)} style={{ background: `linear-gradient(145deg, ${g.tint[0]}, ${g.tint[1]})` }} aria-hidden><I strokeWidth={1.2} /><I strokeWidth={1.5} /></span>; };
function Body({ b }: { b: Block }) {
  if (typeof b === "string") return <p>{b}</p>;
  if ("h" in b) return <h3>{b.h}</h3>;
  if ("ul" in b) return <ul>{b.ul.map((x) => <li key={x}>{x}</li>)}</ul>;
  if ("steps" in b) return <ol>{b.steps.map((x) => <li key={x}>{x}</li>)}</ol>;
  if ("tip" in b) return <aside><Lightbulb size={19} /><p>{b.tip}</p></aside>;
  return <div className="nw-table" tabIndex={0}><table><thead><tr>{b.table[0].map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{b.table.slice(1).map((r) => <tr key={r[0]}>{r.map((c, i) => (i ? <td key={i}>{c}</td> : <th key={i} scope="row">{c}</th>))}</tr>)}</tbody></table></div>;
}
const Spec = ({ label, value, children }: { label: string; value: ReactNode; children?: ReactNode }) => <li><small>{label}</small><b>{value}</b><span>{children}</span></li>;
function Finder({ onGuide }: { onGuide: (id: string) => void }) {
  const [uses, setUses] = useState<Use[]>(["files", "films"]), [tb, setTb] = useState(8), [fail, setFail] = useState<"1" | "2">("1"), r = recommend(uses, tb, fail === "1" ? 1 : 2);
  return (
    <div className="finder">
      <section><h3>What will it do?</h3><div className="fi-uses">{USES.map(([id, l]) => <button type="button" key={id} aria-pressed={uses.includes(id)} onClick={() => setUses((u) => (u.includes(id) ? u.filter((x) => x !== id) : [...u, id]))}>{l}</button>)}</div></section>
      <section><h3><label htmlFor="fi-tb">How much will you store?</label><output>{tb} TB</output></h3><input id="fi-tb" type="range" className="range" min={1} max={60} value={tb} onChange={(e) => setTb(+e.target.value)} style={{ "--p": ((tb - 1) / 59) * 100 + "%" } as React.CSSProperties} /><small className="muted">As a guide, 1 TB holds roughly 250,000 phone photos or 200 films in HD.</small></section>
      <section><h3>How many drives may fail at once?</h3><Segmented label="Drives that may fail" value={fail} onChange={setFail} options={[["1", "One"], ["2", "Two"]]} /></section>
      <div className="fi-out" aria-live="polite"><h3>What to look for</h3><ul>
        <Spec label="Processor" value={r.cpu}>{r.cpuWhy}</Spec><Spec label="Memory" value={`${r.memory} GB`}>Choose a machine that can take more later</Spec>
        <Spec label="Drives" value={`${r.drives.count} × ${r.drives.size} TB`}>{r.drives.level} gives {r.drives.usable} TB{r.other ? `. Or ${r.other.count} × ${r.other.size} TB with ${r.other.level}` : ""}</Spec><Spec label="Network" value={r.network}>{r.networkWhy}</Spec>
        <Spec label="System drive" value="250 GB SSD">Keeps apps quick and lets the hard drives rest</Spec><Spec label="Backup" value={`${tb} TB elsewhere`}>An external drive or a second server</Spec></ul>
        <p className="muted">Drive sizes include about a quarter of extra room to grow.</p></div>
      <div className="fi-more"><Btn onClick={() => onGuide("drives")}>Which drives to buy</Btn><Btn onClick={() => onGuide("cpu-memory")}>Processor and memory</Btn></div>
    </div>
  );
}

/** Guides and software overview. Also served at /news, where no sign-in or setup is needed. */
export default function News({ open: visit }: { /** Set on the public page, which has no windows. */ open?: { label: string; go: () => void } }) {
  const { args, compact, setTitle } = useWin(), saved = useSettings((s) => s.saved), set = useSettings((s) => s.set), software = useEngine((s) => s.software);
  const known = (x?: string) => (GUIDES.some((g) => g.id === x) ? x! : null), VIEW = ["today", "hardware", "finder", "software", "list", "saved"];
  const [view, setView] = useState(args.section && VIEW.includes(args.section) ? args.section : "today"), [id, setId] = useState<string | null>(known(args.section)), [detail, setDetail] = useState(true), [q, setQ] = useState(""), top = useRef<HTMLDivElement>(null);
  useEffect(() => setTitle("News"), [setTitle]);
  useEffect(() => { if (!args.section) return; setId(known(args.section)); if (VIEW.includes(args.section)) setView(args.section); setQ(""); setDetail(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [args]);
  useEffect(() => { top.current?.scrollTo(0, 0); if (visit) window.history.replaceState(null, "", "#" + (id ?? view)); }, [id, view, visit]);
  const go = (v: string) => { setView(v); setId(null); setQ(""); setDetail(true); }, cur = GUIDES.find((g) => g.id === id), t = q.trim().toLowerCase();
  const toStore = (app: string) => (visit ? visit.go() : useWM.getState().open("store", { section: app }));
  const names: Record<string, string> = { today: "Today", hardware: "Hardware", finder: "Find your hardware", software: "Software guides", list: "All software", saved: "Saved" };
  const match = (...x: string[]) => x.join(" ").toLowerCase().includes(t), item = (g: Guide) => <button type="button" className="nw-item" key={g.id} onClick={() => { setId(g.id); setDetail(true); }}><Art g={g} /><span><b>{g.title}</b><small>{g.summary}</small><em>{g.kind === "hardware" ? "Hardware" : "Software"}, {minutes(g)} min</em></span></button>;
  const app = (a: (typeof CATALOG)[number]) => <div className="st-row" key={a.id}><SoftIcon of={a} size={48} /><span className="nw-app"><b>{a.name}</b><small>{a.about}</small></span>{visit ? <a className="get" href={a.site} target="_blank" rel="noreferrer">Website</a> : <button type="button" className="get" onClick={() => toStore(a.id)}>{software.some((s) => s.id === a.id) ? "Installed" : "View"}</button>}</div>;
  const hero = GUIDES[0], found = GUIDES.filter((g) => match(g.title, g.summary, JSON.stringify(g.body))), foundApps = CATALOG.filter((a) => match(a.name, a.tagline, a.about, a.category));
  const grid = (l: Guide[]) => <div className="nw-grid">{l.map(item)}</div>;
  return (
    <AppShell className="news" sideTitle="News" sideWidth={210} title={cur ? (cur.kind === "hardware" ? "Hardware" : "Software guides") : t ? "Search results" : names[view]} detail={detail} onBack={() => (cur ? setId(null) : setDetail(false))}
      sidebar={<><Row icon={<Newspaper size={17} />} active={!compact && view === "today"} onClick={() => go("today")}>Today</Row><Row icon={<Bookmark size={17} />} active={!compact && view === "saved"} onClick={() => go("saved")} end={saved.length || undefined}>Saved</Row><h4>Choose hardware</h4><Row icon={<SlidersHorizontal size={17} />} active={!compact && view === "finder"} onClick={() => go("finder")}>Find your hardware</Row><Row icon={<Cpu size={17} />} active={!compact && view === "hardware"} onClick={() => go("hardware")}>Hardware</Row><h4>Learn the software</h4><Row icon={<FileText size={17} />} active={!compact && view === "software"} onClick={() => go("software")}>Software guides</Row><Row icon={<LayoutGrid size={17} />} active={!compact && view === "list"} onClick={() => go("list")} end={CATALOG.length}>All software</Row></>}
      tools={<>{cur && <TB label={saved.includes(cur.id) ? "Remove from Saved" : "Save"} active={saved.includes(cur.id)} onClick={() => set({ saved: saved.includes(cur.id) ? saved.filter((x) => x !== cur.id) : [cur.id, ...saved] })}><Bookmark size={18} fill={saved.includes(cur.id) ? "currentColor" : "none"} /></TB>}{cur && !compact && <Btn onClick={() => setId(null)}>Back</Btn>}{!cur && !compact && <div className="w-44"><SearchField value={q} onChange={setQ} placeholder="Search guides" /></div>}{visit && <Btn primary className="nw-visit" onClick={visit.go}>{visit.label}</Btn>}</>}>
      <div className="scroll nw-body" ref={top}>
        {cur ? <article className="nw-read"><Art g={cur} className="wide" /><h1>{cur.title}</h1><p className="nw-lead">{cur.summary}</p><div className="nw-text">{cur.body.map((b, i) => <Body key={i} b={b} />)}</div>
          {cur.apps && <section><h2>In this guide</h2>{cur.apps.map((a) => app(CATALOG.find((x) => x.id === a)!))}</section>}
          <section><h2>Read next</h2>{grid(GUIDES.filter((g) => g.kind === cur.kind && g.id !== cur.id).slice(0, 2))}</section></article>
        : <>
          {compact && view !== "finder" && <div className="pb-4"><SearchField value={q} onChange={setQ} placeholder="Search guides" /></div>}
          {t ? (found.length + foundApps.length ? <>{grid(found)}{foundApps.length > 0 && <><h2>Software</h2>{foundApps.map(app)}</>}</> : <Empty title={`Nothing matches “${q}”`} />)
          : view === "today" ? <>
            <button type="button" className="nw-hero" onClick={() => setId(hero.id)}><Art g={hero} className="wide" /><span><b>{hero.title}</b><small>{hero.summary}</small></span></button>
            <button type="button" className="nw-find" onClick={() => go("finder")}><SlidersHorizontal size={26} /><span><b>Find your hardware</b><small>Say what you want to do and see what to buy</small></span></button>
            <h2>Choose hardware</h2>{grid(GUIDES.filter((g) => ["drives", "raid", "cpu-memory", "old-computer"].includes(g.id)))}<h2>Learn the software</h2>{grid(GUIDES.filter((g) => ["films", "photos", "own-cloud", "safe"].includes(g.id)))}
            <p className="muted demo">These guides come with yyfs. Daily news needs the server and will be added with it.</p></>
          : view === "finder" ? <Finder onGuide={setId} />
          : view === "list" ? <div className="st-list">{CATALOG.map(app)}</div>
          : view === "saved" ? (saved.length ? grid(saved.map((s) => GUIDES.find((g) => g.id === s)).filter((g) => !!g)) : <Empty icon={<Bookmark size={38} />} title="Nothing saved yet"><p>Use the bookmark button in a guide to keep it here.</p></Empty>)
          : grid(GUIDES.filter((g) => g.kind === view))}</>}
      </div>
    </AppShell>
  );
}
