"use client";
import { ArrowDownToLine, Check, ChevronRight, Code, Ellipsis, FolderOpen, House, LayoutGrid, NotebookText, PackagePlus, Plus, Sparkles, Trash2, Tv, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CATALOG, CATEGORIES, type CatalogApp } from "@/lib/catalog";
import { activeJob, askRemove, cancel, clearFinished, dismiss, freePort, install, isActive, openSoftware, percent, phaseLabel, power, retry, totals, usedPorts, useEngine, type Job, type Software, type Spec } from "@/lib/engine";
import { fmtSize } from "@/lib/fs";
import { showMenu, useWin } from "@/lib/store";
import { Ring, SoftIcon } from "@/components/software";
import { AppShell, Btn, cx, Empty, Row, SearchField, Segmented, Sheet, TB } from "@/components/ui";

const CAT_ICON = { Media: Tv, Files: FolderOpen, Office: NotebookText, Home: House, Developer: Code };
const mb = (n: number) => fmtSize(n * 1e6);
const password = () => { const a = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; return Array.from(crypto.getRandomValues(new Uint32Array(16)), (n) => a[n % a.length]).join(""); };

function Action({ app, onGet }: { app: { id: string; name: string }; onGet: () => void }) {
  const jobs = useEngine((s) => s.jobs), sw = useEngine((s) => s.software.find((x) => x.id === app.id)), job = activeJob(jobs, app.id);
  if (job) return <Ring job={job} />;
  if (sw) return <button type="button" className="get" onClick={(e) => { e.stopPropagation(); if (sw.web) openSoftware(app.id); else power(app.id, !sw.running); }}>{sw.web ? "Open" : sw.running ? "Stop" : "Start"}</button>;
  return <button type="button" className="get" aria-label={`Get ${app.name}`} onClick={(e) => { e.stopPropagation(); onGet(); }}>Get</button>;
}
function Card({ a, onOpen, onGet }: { a: CatalogApp; onOpen: () => void; onGet: () => void }) {
  return <div className="st-row"><button type="button" className="st-main" onClick={onOpen}><SoftIcon of={a} size={54} /><span><b className="truncate">{a.name}</b><small>{a.tagline}</small></span></button><Action app={a} onGet={onGet} /></div>;
}

function GetSheet({ a, close, done }: { a: CatalogApp; close: () => void; done: () => void }) {
  const [ports, setPorts] = useState(() => { const t = usedPorts(); return a.ports.map((p) => { const h = freePort(p.host ?? p.port, t); t.add(h); return String(h); }); });
  const [env, setEnv] = useState(() => Object.fromEntries((a.env ?? []).map((e) => [e.key, e.secret ? password() : e.value ?? ""]))), [err, setErr] = useState("");
  const go = () => {
    const n = ports.map(Number), used = usedPorts();
    if (n.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) return setErr("Ports must be numbers from 1 to 65535.");
    if (new Set(n).size !== n.length) return setErr("Each entry needs its own port.");
    const clash = n.find((p) => used.has(p)); if (clash) return setErr(`Port ${clash} is already used by another app. ${freePort(clash)} is free.`);
    if ((a.env ?? []).some((e) => !env[e.key].trim())) return setErr("Fill in the user name and password.");
    install({ id: a.id, name: a.name, image: a.image, icon: a.icon, tint: a.tint, mb: a.mb, web: a.web ? n[a.ports.findIndex((p) => p.port === a.web)] : undefined, ports: a.ports.map((p, i) => ({ port: p.port, host: n[i] })), env, mounts: (a.mounts ?? []).map((m) => ({ path: m.path, share: m.share })) });
    done();
  };
  return (
    <Sheet title={`Install ${a.name}`} onClose={close}>
      <p>{mb(a.mb)} download.{a.env?.length ? " Note the password; you need it to sign in." : ""}</p>
      <div className="form">
        {(a.env ?? []).map((e) => <label key={e.key}>{e.label}<input value={env[e.key]} onChange={(x) => { setEnv({ ...env, [e.key]: x.target.value }); setErr(""); }} autoComplete="off" spellCheck={false} /></label>)}
        {a.ports.map((p, i) => <label key={p.port}>{p.label} port<input inputMode="numeric" value={ports[i]} onChange={(e) => { setPorts(ports.map((x, k) => (k === i ? e.target.value : x))); setErr(""); }} /></label>)}
        {(a.mounts ?? []).filter((m) => m.share).map((m) => <label key={m.path}>{m.label}<output>{m.share} shared folder{m.ro ? ", read only" : ""}</output></label>)}
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="sheet-acts"><Btn onClick={close}>Cancel</Btn><Btn primary onClick={go}>Install</Btn></div>
    </Sheet>
  );
}

export function JobRow({ j }: { j: Job }) {
  const [open, setOpen] = useState(false), { cur, tot } = totals(j), live = isActive(j), p = percent(j), left = j.rate ? (tot - cur) / j.rate : 0;
  return (
    <div className={cx("job", j.phase === "error" && "bad")}>
      <div className="job-top"><SoftIcon of={j.spec} size={46} />
        <div className="job-mid"><b className="truncate">{j.spec.name}</b>
          <div className="prog" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={`${j.spec.name}, ${phaseLabel(j)}`} hidden={!live}><i style={{ width: p + "%" }} /></div>
          <small>{phaseLabel(j)}{j.phase === "download" ? `, ${fmtSize(cur)} of ${fmtSize(tot)}` : ""}{j.phase === "download" && j.rate ? `, ${fmtSize(j.rate)}/s, ${left > 60 ? Math.ceil(left / 60) + " min" : Math.max(1, Math.ceil(left)) + " s"} left` : ""}{j.error ? `. ${j.error}` : ""}</small></div>
        {live ? <span className="pct">{p}%</span> : null}
        {live && j.kind === "install" ? <TB label={`Cancel ${j.spec.name}`} onClick={() => cancel(j.id)}><X size={18} /></TB> : !live ? <>{(j.phase === "error" || j.phase === "cancelled") && <Btn onClick={() => retry(j)}>Try again</Btn>}{j.phase === "done" && <Check size={18} className="ok-i" />}<TB label="Remove from list" onClick={() => dismiss(j.id)}><X size={18} /></TB></> : null}
      </div>
      {j.layers.length > 0 && j.phase !== "done" && <><button type="button" className="more" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={14} className={cx(open && "rotate-90")} />{j.layers.filter((l) => l.cur >= l.tot - 1).length} of {j.layers.length} parts</button>
        {open && <ul className="layers">{j.layers.map((l) => <li key={l.id}><code>{l.id}</code><div className="prog"><i style={{ width: (l.cur / l.tot) * 100 + "%" }} /></div><small>{fmtSize(l.tot)}</small></li>)}</ul>}</>}
    </div>
  );
}
function InstalledRow({ s, onInfo }: { s: Software; onInfo?: () => void }) {
  const job = activeJob(useEngine((e) => e.jobs), s.id);
  return (
    <div className="st-row"><button type="button" className="st-main" onClick={onInfo} disabled={!onInfo} style={{ opacity: 1 }}><SoftIcon of={s} size={48} /><span><b className="truncate">{s.name}</b><small><i className={cx("led", s.running && "on")} />{job ? "Deleting…" : s.running ? "Running" : "Stopped"}{s.web && !job ? `, port ${s.web}` : ""}</small></span></button>
      {job ? <Ring job={job} /> : <>{s.web && <button type="button" className="get" onClick={() => openSoftware(s.id)}>Open</button>}<TB label={`More for ${s.name}`} onClick={(e) => showMenu(e, [{ label: s.running ? "Stop" : "Start", onClick: () => power(s.id, !s.running) }])}><Ellipsis size={18} /></TB><TB label={`Delete ${s.name}`} onClick={() => askRemove(s.id)}><Trash2 size={17} /></TB></>}
    </div>
  );
}

type Pair = { a: string; b: string };
function Pairs({ title, rows, set, a, b, add }: { title: string; rows: Pair[]; set: (r: Pair[]) => void; a: string; b: string; add: string }) {
  const up = (i: number, p: Partial<Pair>) => set(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return <fieldset className="pairs"><legend>{title}</legend>{rows.map((r, i) => <div key={i}><input className="field" value={r.a} placeholder={a} aria-label={`${title}: ${a}`} onChange={(e) => up(i, { a: e.target.value })} spellCheck={false} />{b && <input className="field" value={r.b} placeholder={b} aria-label={`${title}: ${b}`} onChange={(e) => up(i, { b: e.target.value })} spellCheck={false} />}<TB label="Remove row" onClick={() => set(rows.filter((_, k) => k !== i))}><X size={16} /></TB></div>)}<button type="button" className="add" onClick={() => set([...rows, { a: "", b: "" }])}><Plus size={14} />{add}</button></fieldset>;
}
const TINTS: Spec["tint"][] = [["#6f8cff", "#3a48c9"], ["#ff8fb8", "#c93a78"], ["#4fd1b5", "#13806f"], ["#ffb35c", "#d1651a"], ["#a98bff", "#5c37c7"]];
function Custom({ done }: { done: () => void }) {
  const [from, setFrom] = useState<"image" | "file">("image"), [image, setImage] = useState(""), [file, setFile] = useState<File | null>(null), [name, setName] = useState(""), [ports, setPorts] = useState<Pair[]>([{ a: "", b: "" }]), [vols, setVols] = useState<Pair[]>([]), [env, setEnv] = useState<Pair[]>([]), [err, setErr] = useState(""), [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const auto = from === "file" ? file?.name.replace(/\.(tar|tgz|tar\.gz)$/i, "") ?? "" : image.trim().split("/").pop()!.split(/[:@]/)[0];
  const take = (f?: File) => { if (!f) return; if (!/\.(tar|tgz|tar\.gz)$/i.test(f.name)) return setErr("Choose an image file ending in .tar, .tar.gz or .tgz. You can make one with “docker save”."); setFile(f); setErr(""); };
  const go = () => {
    const label = name.trim() || auto, id = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40), st = useEngine.getState();
    if (from === "image" && !/^[a-z0-9][a-z0-9._-]*(:\d+)?(\/[a-z0-9._-]+)*(:[\w.-]+)?(@sha256:[a-f0-9]{64})?$/.test(image.trim())) return setErr("Enter an image name such as nginx:latest or ghcr.io/owner/app:1.0.");
    if (from === "file" && !file) return setErr("Choose an image file first.");
    if (!id) return setErr("Give it a name with at least one letter or digit.");
    if (st.software.some((s) => s.id === id) || activeJob(st.jobs, id) || CATALOG.some((c) => c.id === id)) return setErr(`“${label}” is already taken. Choose another name.`);
    const ps = ports.filter((p) => p.a || p.b).map((p) => ({ port: Number(p.a), host: Number(p.b || p.a) })), ok = (n: number) => Number.isInteger(n) && n > 0 && n < 65536, used = usedPorts();
    if (!ps.every((p) => ok(p.port) && ok(p.host))) return setErr("Ports must be numbers from 1 to 65535.");
    if (new Set(ps.map((p) => p.host)).size !== ps.length) return setErr("Each row needs its own port on the server.");
    const clash = ps.find((p) => used.has(p.host)); if (clash) return setErr(`Port ${clash.host} is already used by another app. ${freePort(clash.host)} is free.`);
    const ms = vols.map((v) => v.a.trim()).filter(Boolean); if (!ms.every((m) => /^\/[^:,]+$/.test(m))) return setErr("Storage folders must be full paths inside the app, such as /data.");
    const es = env.filter((e) => e.a.trim()); if (!es.every((e) => /^[A-Za-z_][\w.-]*$/.test(e.a.trim()))) return setErr("Setting names can use letters, digits and underscores.");
    install({ id, name: label, image: from === "file" ? `${id}:latest` : image.trim(), upload: from === "file", icon: "box", tint: TINTS[id.length % TINTS.length], mb: from === "file" ? Math.max(0.01, file!.size / 1e6) : 40 + ((image.length * 53) % 260), web: ps[0]?.host, ports: ps, env: Object.fromEntries(es.map((e) => [e.a.trim(), e.b])), mounts: ms.map((path) => ({ path })) });
    done();
  };
  return (
    <div className="custom">
      <Segmented label="Source" value={from} onChange={(v) => { setFrom(v); setErr(""); }} options={[["image", "From a registry"], ["file", "Upload a file"]]} />
      {from === "image" ? <label className="lab">Image<input className="field" value={image} onChange={(e) => { setImage(e.target.value); setErr(""); }} placeholder="nginx:latest" autoCapitalize="off" spellCheck={false} /><small>From Docker Hub, or any other registry if you include its address.</small></label>
        : <button type="button" className={cx("drop", over && "over")} onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); take(e.dataTransfer.files[0]); }}><Upload size={24} /><b>{file ? file.name : "Choose or drop an image file"}</b><small>{file ? fmtSize(file.size) : "A .tar made with “docker save”"}</small></button>}
      <input ref={input} type="file" accept=".tar,.tgz,.gz" hidden onChange={(e) => take(e.target.files?.[0])} />
      <label className="lab">Name<input className="field" value={name} onChange={(e) => { setName(e.target.value); setErr(""); }} placeholder={auto || "My app"} maxLength={40} /></label>
      <Pairs title="Ports" rows={ports} set={setPorts} a="In the app, such as 80" b="On this server" add="Add port" />
      <Pairs title="Storage" rows={vols} set={setVols} a="Folder in the app, such as /data" b="" add="Add folder" />
      <Pairs title="Settings" rows={env} set={setEnv} a="NAME" b="Value" add="Add setting" />
      <p className="muted">The first port is used as the app’s web page. Anything outside the storage folders is lost when the app is deleted.</p>
      {err && <p className="err" role="alert">{err}</p>}
      <Btn primary className="big" onClick={go}>Install</Btn>
    </div>
  );
}
function Detail({ a, onGet }: { a: CatalogApp; onGet: () => void }) {
  const sw = useEngine((s) => s.software.find((x) => x.id === a.id)), job = activeJob(useEngine((s) => s.jobs), a.id), [show, setShow] = useState(false);
  return (
    <article className="detail">
      <header><SoftIcon of={a} size={108} /><div><h2>{a.name}</h2><p>{a.tagline}</p><div className="flex items-center gap-2"><Action app={a} onGet={onGet} />{sw && !job && <Btn danger onClick={() => askRemove(a.id)}>Delete</Btn>}</div></div></header>
      {job && <JobRow j={job} />}
      <ul className="facts"><li><small>Download</small><b>{mb(a.mb)}</b></li><li><small>Category</small><b>{a.category}</b></li><li><small>Web page</small><b>{a.web ? "Yes" : "No"}</b></li></ul>
      <p className="about-t">{a.about}</p>
      {a.login && <><h3>First sign-in</h3><p className="about-t">{a.login}</p></>}
      {sw && Object.keys(sw.env).length > 0 && <><h3>Sign-in details</h3><dl className="kv">{(a.env ?? []).filter((e) => sw.env[e.key]).map((e) => <span key={e.key} className="contents"><dt>{e.label}</dt><dd>{e.secret && !show ? <button type="button" className="link" onClick={() => setShow(true)}>Show password</button> : <code>{sw.env[e.key]}</code>}</dd></span>)}</dl></>}
      {!!a.mounts?.length && <><h3>What it stores</h3><dl className="kv">{a.mounts.map((m) => <span key={m.path} className="contents"><dt>{m.label}</dt><dd>{m.share ? `${m.share} shared folder` : "Its own storage"}</dd></span>)}</dl></>}
      <h3>Information</h3><dl className="kv"><dt>Image</dt><dd><code>{a.image}</code></dd><dt>Website</dt><dd><a href={a.site} target="_blank" rel="noreferrer">{a.site.replace("https://", "")}</a></dd></dl>
    </article>
  );
}

export default function Store() {
  const { args, compact, setTitle } = useWin(), { software, jobs } = useEngine(), [view, setView] = useState("discover"), [app, setApp] = useState<string | null>(null), [get, setGet] = useState<CatalogApp | null>(null), [detail, setDetail] = useState(true), [q, setQ] = useState("");
  useEffect(() => setTitle("App Store"), [setTitle]);
  useEffect(() => { const s = args.section; if (!s) return; const hit = CATALOG.some((a) => a.id === s); setApp(hit ? s : null); if (!hit) setView(s); setQ(""); setDetail(true); }, [args]);
  const live = jobs.filter(isActive), go = (v: string) => { setView(v); setApp(null); setQ(""); setDetail(true); }, cur = CATALOG.find((a) => a.id === app), t = q.trim().toLowerCase();
  const found = CATALOG.filter((a) => (t ? `${a.name} ${a.tagline} ${a.about} ${a.category}`.toLowerCase().includes(t) : a.category === view)), names: Record<string, string> = { discover: "Discover", installed: "Installed", downloads: "Downloads", custom: "Install your own" };
  const card = (a: CatalogApp) => <Card key={a.id} a={a} onOpen={() => { setApp(a.id); setDetail(true); }} onGet={() => setGet(a)} />;
  const heroes = ["jellyfin", "home-assistant", "nextcloud"].map((id) => CATALOG.find((a) => a.id === id)!);
  return (
    <AppShell className="store" sideTitle="App Store" sideWidth={200} title={cur ? cur.name : t ? "Search results" : names[view] ?? view} detail={detail} onBack={() => (cur ? setApp(null) : setDetail(false))}
      sidebar={<><Row icon={<Sparkles size={17} />} active={!compact && view === "discover"} onClick={() => go("discover")}>Discover</Row>{CATEGORIES.map((c) => { const I = CAT_ICON[c]; return <Row key={c} icon={<I size={17} />} active={!compact && view === c} onClick={() => go(c)}>{c}</Row>; })}
        <h4>On this server</h4><Row icon={<LayoutGrid size={17} />} active={!compact && view === "installed"} onClick={() => go("installed")} end={software.length}>Installed</Row><Row icon={<ArrowDownToLine size={17} />} active={!compact && view === "downloads"} onClick={() => go("downloads")} end={live.length || undefined}>Downloads</Row><Row icon={<PackagePlus size={17} />} active={!compact && view === "custom"} onClick={() => go("custom")}>Install your own</Row></>}
      tools={<>{cur && !compact && <Btn onClick={() => setApp(null)}>Back</Btn>}{!cur && !compact && <div className="w-44"><SearchField value={q} onChange={setQ} placeholder="Search apps" /></div>}{live.length > 0 && view !== "downloads" && <button type="button" className="live" onClick={() => go("downloads")}><ArrowDownToLine size={14} />{live.length} active</button>}</>}>
      <div className="scroll st-body" key={app ?? view}>
        {compact && !cur && view !== "custom" && view !== "downloads" && <div className="pb-3"><SearchField value={q} onChange={setQ} placeholder="Search apps" /></div>}
        {cur ? <Detail a={cur} onGet={() => setGet(cur)} /> : t ? (found.length ? <div className="st-grid">{found.map(card)}</div> : <Empty title={`No apps match “${q}”`}><p>If it has a Docker image, you can install it yourself.</p><Btn primary onClick={() => go("custom")}>Install your own</Btn></Empty>)
          : view === "discover" ? <><div className="heroes">{heroes.map((a) => <button type="button" key={a.id} onClick={() => setApp(a.id)} style={{ background: `linear-gradient(150deg, ${a.tint[0]}, ${a.tint[1]})` }}><span><b>{a.name}</b><small>{a.tagline}</small></span><SoftIcon of={a} size={76} /></button>)}</div>{CATEGORIES.map((c) => <section key={c}><h3 className="st-h">{c}</h3><div className="st-grid">{CATALOG.filter((a) => a.category === c).map(card)}</div></section>)}<p className="muted demo">Preview: installing is simulated until the server is connected. Nothing is downloaded.</p></>
          : view === "installed" ? (software.length ? <div className="st-list">{software.map((s) => <InstalledRow key={s.id} s={s} onInfo={CATALOG.some((a) => a.id === s.id) ? () => setApp(s.id) : undefined} />)}</div> : <Empty icon={<LayoutGrid size={40} />} title="Nothing installed yet"><Btn primary onClick={() => go("discover")}>Browse apps</Btn></Empty>)
          : view === "downloads" ? (jobs.length ? <div className="st-list">{jobs.map((j) => <JobRow key={j.id} j={j} />)}{jobs.some((j) => !isActive(j)) && <div className="pt-3 text-right"><Btn onClick={clearFinished}>Clear finished</Btn></div>}</div> : <Empty icon={<ArrowDownToLine size={40} />} title="No downloads"><p>Apps you install or delete show their progress here.</p></Empty>)
          : view === "custom" ? <Custom done={() => go("downloads")} /> : <div className="st-grid">{found.map(card)}</div>}
      </div>
      {get && <GetSheet a={get} close={() => setGet(null)} done={() => { setGet(null); if (!app) go("downloads"); }} />}
    </AppShell>
  );
}
