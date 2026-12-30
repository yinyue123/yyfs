"use client";
import { Cpu, Gauge, HardDrive, LayoutGrid, MemoryStick, Network, Table2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useEngine } from "@/lib/engine";
import { fmtSize } from "@/lib/fs";
import { appLoad, cores, driveTemp, history, MEM_TOTAL, RANGES, sample, type Metric, type Point, type Range } from "@/lib/metrics";
import { NET } from "@/lib/mock";
import { usePool, useSettings, useWin, useWM } from "@/lib/store";
import { Spark, TimeChart, type Line } from "@/components/chart";
import { SoftIcon } from "@/components/software";
import { AppShell, Btn, Empty, Row, Segmented, TB } from "@/components/ui";

const rate = (n: number) => (n < 1 ? "0" : fmtSize(Math.round(n)) + "/s"), pct = (n: number) => `${n < 10 && n % 1 ? n.toFixed(1) : Math.round(n)}%`, bytes = (n: number) => (n ? fmtSize(n) : "0");
const VIEWS = [["overview", "Overview", Gauge], ["cpu", "Processor", Cpu], ["mem", "Memory", MemoryStick], ["net", "Network", Network], ["disk", "Disk", HardDrive], ["apps", "Apps", LayoutGrid]] as const;
const SERIES: Record<string, [Metric, string][]> = { cpu: [["cpu", "Processor"]], mem: [["mem", "Memory"]], net: [["rx", "Received"], ["tx", "Sent"]], disk: [["read", "Read"], ["write", "Written"]] };
const FMT: Record<string, (n: number) => string> = { cpu: pct, mem: bytes, net: rate, disk: rate };
const TICKS: Record<string, number[] | undefined> = { cpu: [0, 25, 50, 75, 100], mem: [0, 4e9, 8e9, 12e9, 16e9] };
const lines = (v: string, h: Point[]): Line[] => SERIES[v].map(([k, name], i) => ({ name, color: `var(--viz-${i + 1})`, values: h.map((p) => p.avg[k]) }));
const Bar = ({ label, value, of, text, color = "var(--viz-1)" }: { label: ReactNode; value: number; of: number; text: string; color?: string }) => <div className="mo-bar"><span className="truncate">{label}</span><i><b style={{ width: Math.min(100, (value / of) * 100) + "%", background: color }} /></i><em>{text}</em></div>;

export default function Monitor() {
  const { args, compact, setTitle } = useWin(), software = useEngine((s) => s.software), POOL = usePool(), open = useWM((s) => s.open), tz = useSettings((s) => s.tz) || undefined, hour12 = !useSettings((s) => s.clock24);
  const [view, setView] = useState<string>(args.section ?? "overview"), [detail, setDetail] = useState(true), [range, setRange] = useState<Range>("live"), [table, setTable] = useState(false), [now, setNow] = useState(() => Date.now()), [by, setBy] = useState<"cpu" | "mem">("cpu");
  useEffect(() => setTitle("Monitor"), [setTitle]);
  useEffect(() => { if (args.section) { setView(args.section); setDetail(true); } }, [args]);
  useEffect(() => { const t = setInterval(() => !document.hidden && setNow(Date.now()), 2000); return () => clearInterval(t); }, []);
  const R = RANGES[range], slot = Math.floor(now / R.step);
  const h = useMemo(() => history(range, slot * RANGES[range].step, software), [range, slot, software]), tick = Math.floor(now / 2000) * 2000, cur = sample(tick, software), times = h.map((p) => p.t), sum = (k: (s: Point) => number) => h.reduce((a, p) => a + k(p), 0) / h.length;
  const time = (o: Intl.DateTimeFormatOptions) => (t: number) => new Date(t).toLocaleString(undefined, { ...o, hour12: o.hour ? hour12 : undefined, timeZone: tz });
  const full = time(range === "live" ? { hour: "2-digit", minute: "2-digit", second: "2-digit" } : { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const axis = range === "live" ? (t: number) => { const s = Math.round((times[times.length - 1] - t) / 1000); return s ? `${s} s ago` : "Now"; } : time(range === "week" || range === "month" ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" });
  const name = VIEWS.find((v) => v[0] === view)![1], go = (v: string) => { setView(v); setDetail(true); };
  const apps = software.map((s) => ({ s, ...appLoad(s, tick) })).sort((a, b) => b[by] - a[by]), appMem = apps.reduce((n, a) => n + a.mem, 0), cache = Math.min(5.2e9, MEM_TOTAL - cur.mem);

  const head: Record<string, [string, string]> = { cpu: [pct(cur.cpu), `${cores(tick, cur.cpu).length} cores`], mem: [fmtSize(cur.mem), `of ${fmtSize(MEM_TOTAL)}`], net: [rate(cur.rx + cur.tx), `${rate(cur.rx)} in, ${rate(cur.tx)} out`], disk: [rate(cur.read + cur.write), `${rate(cur.read)} read, ${rate(cur.write)} written`] };
  const stats = (v: string) => SERIES[v].map(([k, n], i) => { const top = h.reduce((a, p) => (p.max[k] > a.max[k] ? p : a)); return (
    <div className="mo-stat" key={k}>{SERIES[v].length > 1 && <h4><i style={{ background: `var(--viz-${i + 1})` }} />{n}</h4>}<dl><div><dt>Now</dt><dd>{FMT[v](cur[k])}</dd></div><div><dt>Average</dt><dd>{FMT[v](sum((p) => p.avg[k]))}</dd></div><div><dt>Highest</dt><dd>{FMT[v](top.max[k])}<small>{full(top.t)}</small></dd></div></dl></div>); });
  const extra: Record<string, ReactNode> = {
    cpu: <section className="mo-card"><h3>Cores, now</h3>{cores(tick, cur.cpu).map((c, i) => <Bar key={i} label={`Core ${i + 1}`} value={c} of={100} text={pct(c)} />)}</section>,
    mem: <section className="mo-card"><h3>In use, now</h3><Bar label="Apps" value={appMem} of={MEM_TOTAL} text={fmtSize(appMem)} /><Bar label="System" value={cur.mem - appMem} of={MEM_TOTAL} text={fmtSize(cur.mem - appMem)} /><Bar label="File cache" value={cache} of={MEM_TOTAL} text={fmtSize(cache)} color="var(--muted)" /><p className="muted">The file cache speeds up reading and is given back whenever an app needs it.</p></section>,
    net: <section className="mo-card"><h3>Ethernet</h3><dl className="kv"><dt>Address</dt><dd>{NET.ip}</dd><dt>Link speed</dt><dd>{NET.speed}</dd><dt>Link in use</dt><dd>{pct((Math.max(cur.rx, cur.tx) * 8 * 100) / 2.5e9)}</dd></dl></section>,
    disk: <><section className="mo-card"><h3>Space</h3><Bar label={POOL.name} value={POOL.used} of={POOL.total} text={`${fmtSize(POOL.total - POOL.used)} free`} /></section><section className="mo-card"><h3>Drives</h3><table className="mo-table"><thead><tr><th>Drive</th><th>Size</th><th>Temperature</th><th>State</th></tr></thead><tbody>{POOL.disks.map(([n, z], i) => <tr key={n}><td>{n}</td><td>{z}</td><td>{driveTemp(now, i)} °C</td><td><span className="ok">Healthy</span></td></tr>)}</tbody></table></section></>,
  };
  const chart = (v: string, height?: number) => <TimeChart times={times} lines={lines(v, h)} fmt={FMT[v]} ticks={TICKS[v]} label={`${VIEWS.find((x) => x[0] === v)![1]}, ${R.label}`} timeLabel={full} axisLabel={axis} height={height} />;
  return (
    <AppShell className="monitor" sideTitle="Monitor" sideWidth={180} title={name} detail={detail} onBack={() => setDetail(false)}
      sidebar={VIEWS.map(([id, l, I]) => <Row key={id} icon={<I size={17} />} active={!compact && view === id} onClick={() => go(id)} end={id === "cpu" ? pct(Math.round(cur.cpu)) : id === "mem" ? pct(Math.round((cur.mem / MEM_TOTAL) * 100)) : undefined}>{l}</Row>)}
      tools={view in SERIES ? <TB label={table ? "Show chart" : "Show as table"} active={table} onClick={() => setTable(!table)}><Table2 size={17} /></TB> : undefined}>
      <div className="scroll mo-body" key={view}>
        {view === "apps" ? <>
          <div className="mo-top"><Segmented label="Sort by" value={by} onChange={setBy} options={[["cpu", "Processor"], ["mem", "Memory"]]} /></div>
          {software.length ? <section className="mo-card"><table className="mo-table"><thead><tr><th>App</th><th>Processor</th><th>Memory</th></tr></thead><tbody>{apps.map(({ s, cpu, mem }) => <tr key={s.id}><td><span className="mo-app"><SoftIcon of={s} size={28} /><b className="truncate">{s.name}</b></span></td><td>{s.running ? pct(cpu) : "Stopped"}</td><td>{s.running ? fmtSize(mem) : "–"}</td></tr>)}</tbody></table></section> : <Empty icon={<LayoutGrid size={40} />} title="No apps installed"><p>Apps you install show their load here.</p><Btn primary onClick={() => open("store")}>Open App Store</Btn></Empty>}
          {software.length > 0 && <p className="mo-manage"><Btn onClick={() => open("docker")}>Manage in Docker</Btn></p>}</>
        : <>
          <div className="mo-top"><Segmented label="Time range" value={range} onChange={setRange} options={(Object.keys(RANGES) as Range[]).map((k) => [k, compact ? { live: "Live", hour: "1h", day: "24h", week: "7d", month: "30d" }[k] : RANGES[k].label, RANGES[k].label] as const)} /></div>
          {view === "overview" ? <div className="mo-grid">{(["cpu", "mem", "net", "disk"] as const).map((v) => { const I = VIEWS.find((x) => x[0] === v)!; return <button type="button" className="mo-tile" key={v} onClick={() => go(v)}><span className="mo-tl">{I[1]}</span><b>{head[v][0]}</b><small>{head[v][1]}</small><Spark lines={lines(v, h)} max={TICKS[v]?.at(-1)} /></button>; })}</div>
          : <>
            <section className="mo-card"><div className="mo-head"><b>{head[view][0]}</b><small>{head[view][1]}</small></div>
              {table ? <div className="mo-scroll" tabIndex={0}><table className="mo-table"><thead><tr><th>Time</th>{SERIES[view].map(([k, n]) => <th key={k}>{n}</th>)}</tr></thead><tbody>{[...h].reverse().map((p) => <tr key={p.t}><td>{full(p.t)}</td>{SERIES[view].map(([k]) => <td key={k}>{FMT[view](p.avg[k])}</td>)}</tr>)}</tbody></table></div> : chart(view)}
              <p className="muted">{R.note}.</p></section>
            <section className="mo-card mo-stats">{stats(view)}</section>{extra[view]}</>}
        </>}
        <p className="muted demo">Preview: these are sample readings until the server is connected.</p>
      </div>
    </AppShell>
  );
}
