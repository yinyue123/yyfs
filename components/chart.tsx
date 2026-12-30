"use client";
import { useEffect, useRef, useState } from "react";

export type Line = { name: string; color: string; values: number[] };
/** Round upper limit and tick values for an axis that starts at zero. */
function scale(max: number, count = 4) {
  const raw = Math.max(max, 1e-9) / count, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find((x) => x * p >= raw)! * p;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
}
const path = (v: number[], x: (i: number) => number, y: (n: number) => number) => v.map((n, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(n).toFixed(1)}`).join("");

/** Line chart over time. One series is drawn with a light fill, several get a legend. */
export function TimeChart({ times, lines, fmt, ticks, label, timeLabel, axisLabel, height = 210 }: { times: number[]; lines: Line[]; fmt: (n: number) => string; ticks?: number[]; label: string; timeLabel: (t: number) => string; axisLabel: (t: number) => string; height?: number }) {
  const box = useRef<HTMLDivElement>(null), [w, setW] = useState(0), [at, setAt] = useState<number | null>(null);
  useEffect(() => { const o = new ResizeObserver(([e]) => setW(e.contentRect.width)); o.observe(box.current!); return () => o.disconnect(); }, []);
  const n = times.length, tk = ticks ?? scale(Math.max(...lines.flatMap((l) => l.values)) * 1.08), top = tk[tk.length - 1], L = 66, R = 12, T = 10, B = 24, pw = Math.max(1, w - L - R), ph = height - T - B;
  const x = (i: number) => L + (i / (n - 1)) * pw, y = (v: number) => T + ph - (Math.min(v, top) / top) * ph, i = at === null ? null : Math.min(at, n - 1);
  const count = Math.max(2, Math.min(6, Math.floor(pw / 105))), marks = Array.from({ length: count }, (_, k) => Math.round((k / (count - 1)) * (n - 1)));
  const find = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - L) / pw) * (n - 1))))); };
  return (
    <figure className="chart">
      {lines.length > 1 && <div className="ch-legend">{lines.map((l) => <span key={l.name}><i style={{ background: l.color }} />{l.name}</span>)}</div>}
      <div ref={box} className="ch-box" style={{ height }} tabIndex={0} role="group" aria-label={`${label}. Use the left and right arrow keys to read values.`} onPointerMove={find} onPointerDown={find} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0; if (d) { e.preventDefault(); setAt(Math.max(0, Math.min(n - 1, (i ?? n - 1 - Math.min(d, 0)) + d))); } }}>
        {w > 0 && <svg width={w} height={height} aria-hidden>
          {tk.map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} className="ch-grid" /><text x={L - 9} y={y(v) + 4} textAnchor="end">{fmt(v)}</text></g>)}
          {marks.map((m, k) => <text key={k} x={x(m)} y={height - 5} textAnchor={k === 0 ? "start" : k === count - 1 ? "end" : "middle"}>{axisLabel(times[m])}</text>)}
          {lines.length === 1 && <path d={`${path(lines[0].values, x, y)}L${x(n - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} fill={lines[0].color} opacity=".12" />}
          {i !== null && <line x1={x(i)} x2={x(i)} y1={T} y2={T + ph} className="ch-cross" />}
          {lines.map((l) => <path key={l.name} d={path(l.values, x, y)} fill="none" stroke={l.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
          {lines.map((l) => <circle key={l.name} cx={x(i ?? n - 1)} cy={y(l.values[i ?? n - 1])} r="4.5" fill={l.color} className="ch-dot" />)}
        </svg>}
        {i !== null && <div className="ch-tip" role="status" style={x(i) > w / 2 ? { right: w - x(i) + 12 } : { left: x(i) + 12 }}>{lines.map((l) => <div key={l.name}><i style={{ background: l.color }} /><b>{fmt(l.values[i])}</b>{lines.length > 1 && <span>{l.name}</span>}</div>)}<small>{timeLabel(times[i])}</small></div>}
      </div>
    </figure>
  );
}
/** Small trend line for overview cards; the card beside it states the value. */
export function Spark({ lines, max }: { lines: Line[]; max?: number }) {
  const top = max ?? (Math.max(...lines.flatMap((l) => l.values)) * 1.1 || 1), n = lines[0].values.length, x = (i: number) => (i / (n - 1)) * 200, y = (v: number) => 47 - (Math.min(v, top) / top) * 44;
  return <svg viewBox="0 0 200 48" preserveAspectRatio="none" className="spark" aria-hidden>{lines.length === 1 && <path d={`${path(lines[0].values, x, y)}L200 48L0 48Z`} fill={lines[0].color} opacity=".12" />}{lines.map((l) => <path key={l.name} d={path(l.values, x, y)} fill="none" stroke={l.color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}</svg>;
}
