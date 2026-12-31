"use client";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { baseName } from "@/lib/fs";
import { logout, refreshPath, setTurn, useNas, watchSpeed, type Phase } from "@/lib/nas";
import { useWM } from "@/lib/store";
import { Btn, cx, Switch } from "./ui";

const PATHS: Record<string, string> = { direct: "Direct", relay: "Relay (TURN)", "relay/udp": "Relay (TURN over UDP)", "relay/tcp": "Relay (TURN over TCP)", "relay/tls": "Relay (TURN over TLS)" };
export const pathLabel = (p: string) => PATHS[p] ?? "Not connected";
export const phaseLabel = (p: Phase, path: string) => (p === "online" ? `Connected: ${pathLabel(path)}` : p === "offline" ? "The NAS is offline" : "Reconnecting…");
const host = (u: string) => { const m = /^(turns?):([^?]+)(?:\?transport=(\w+))?/.exec(u); return m ? `${m[2]} (${m[1] === "turns" ? "TLS" : (m[3] ?? "udp").toUpperCase()})` : u; };

type Own = { url: string; username: string };
/** Settings, Network: how this browser reaches the NAS. */
export function ConnectionSettings() {
  const { phase, path, relay, rtt, choices, turn, relayOnly, nas, user } = useNas();
  const [own, setOwn] = useState<Own[]>([]), [url, setUrl] = useState(""), [name, setName] = useState(""), [pass, setPass] = useState(""), [err, setErr] = useState("");
  useEffect(() => { void refreshPath(); const t = setInterval(() => void refreshPath(), 3000); return () => clearInterval(t); }, []);
  useEffect(() => { fetch("/api/v1/turn").then((r) => r.json()).then((j: { servers: Own[] }) => setOwn(j.servers)).catch(() => {}); }, []);
  const save = async (list: (Own & { credential?: string })[]) => {
    const r = await fetch("/api/v1/turn", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ servers: list }) }).catch(() => null);
    const j = (await r?.json().catch(() => null)) as { servers?: Own[]; msg?: string } | null;
    if (!r?.ok || !j?.servers) return setErr(j?.msg ?? "The server could not save this.");
    setOwn(j.servers); setUrl(""); setName(""); setPass(""); setErr("");
    setTurn(turn && list.some((o) => o.url === turn) || choices.includes(turn) && !own.some((o) => o.url === turn) ? turn : "", relayOnly); // the hub hands out the new list with this
  };
  return <>
    <section className="grp"><h3>Connection</h3><div>
      <div className="line"><span>{nas || "NAS"}<small>{phaseLabel(phase, path)}</small></span><code>{phase === "online" ? `${rtt < 1 ? "< 1" : Math.round(rtt)} ms` : ""}</code></div>
      {relay && <div className="line"><span>In use</span><code>{host(relay)}</code></div>}
      <label className="line"><span>TURN server<small>Used when a direct connection is not possible</small></span><select value={choices.includes(turn) ? turn : ""} onChange={(e) => setTurn(e.target.value, relayOnly)}><option value="">Automatic</option>{choices.map((c) => <option key={c} value={c}>{host(c)}</option>)}</select></label>
      <div className="line"><span>Always use a TURN server<small>For testing, or if the direct line is bad</small></span><Switch label="Always use a TURN server" on={relayOnly} onChange={(v) => setTurn(turn, v)} /></div>
    </div><p>Changing this does not interrupt transfers.</p></section>
    <section className="grp"><h3>Your own TURN servers</h3><div>
      {own.map((o) => <div className="line" key={o.url}><span>{host(o.url)}<small>{o.username}</small></span><Btn danger onClick={() => void save(own.filter((x) => x !== o))}>Remove</Btn></div>)}
      <form className="turn-add" onSubmit={(e) => { e.preventDefault(); void save([...own, { url: url.trim(), username: name, credential: pass }]); }}>
        <input className="field" value={url} placeholder="turn:turn.example.com:3478?transport=tcp" aria-label="TURN address" autoCapitalize="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
        <input className="field" value={name} placeholder="User name" aria-label="TURN user name" autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <input className="field" type="password" value={pass} placeholder="Password" aria-label="TURN password" autoComplete="new-password" onChange={(e) => setPass(e.target.value)} />
        <Btn type="submit" disabled={!url.trim()}>Add</Btn>
      </form></div>{err && <p role="alert">{err}</p>}</section>
    <section className="grp"><div><div className="line"><span>Signed in as {user}</span><Btn onClick={() => void logout()}>Sign out</Btn></div></div></section></>;
}

/** The way to the NAS: a straight line, or one over a server between the two. */
export function LineIcon({ size = 18 }: { size?: number }) {
  const phase = useNas((s) => s.phase), relay = useNas((s) => s.path.startsWith("relay")), on = phase === "online", off = phase === "offline";
  return <svg className={cx("line-i", !on && !off && "busy")} width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
    {on && relay ? <><path d="M5.2 11.7 8 7.8M12 7.8l2.8 3.9" /><rect x="7.2" y="3" width="5.6" height="4.6" rx="1.4" /></> : <path d="M6.6 10h6.8" strokeDasharray={on ? undefined : ".1 3.35"} />}
    <circle cx="3.9" cy={on && relay ? 13.8 : 10} r="2.5" fill="currentColor" stroke="none" /><circle cx="16.1" cy={on && relay ? 13.8 : 10} r="2.5" fill={off ? "none" : "currentColor"} stroke={off ? "currentColor" : "none"} strokeWidth="1.5" />
  </svg>;
}
const word = (p: Phase, path: string) => (p === "online" ? (path.startsWith("relay") ? "Relay" : path ? "Direct" : "") : p === "offline" ? "Offline" : "Connecting…");
/** "3.4 MB/s". What keeps the line open does not count. */
const speed = (n: number) => (n < 1000 ? "0 KB/s" : n < 999500 ? `${Math.round(n / 1000)} KB/s` : `${(n / 1e6).toFixed(n < 99.95e6 ? 1 : 0)} MB/s`);
const delay = (ms: number) => `${ms < 1 ? "< 1" : Math.round(ms)} ms`;
/** What the menu of the icon says; also in the phone's Control Center. */
export function LineInfo({ alone = false }: { alone?: boolean }) {
  const { phase, path, relay, rtt, nas, down, upward, relayOnly, address } = useNas(), on = phase === "online", over = path.startsWith("relay");
  useEffect(() => { void refreshPath(); const t = setInterval(() => void refreshPath(), 2000); return () => clearInterval(t); }, []);
  useEffect(() => (alone ? watchSpeed() : undefined), [alone]);
  return <>
    <div className="line-top"><LineIcon size={26} /><span><b className="truncate">{nas || "NAS"}</b><small>{phaseLabel(phase, path)}</small></span></div>
    {on && <dl><dt>Download</dt><dd>{speed(down)}</dd><dt>Upload</dt><dd>{speed(upward)}</dd><dt>Delay</dt><dd>{delay(rtt)}</dd>{address && <><dt>{over ? "Relay address" : "NAS address"}</dt><dd className="sel">{address}</dd></>}{over && relay && <><dt>TURN server</dt><dd>{host(relay)}</dd></>}</dl>}
    <p>{on ? (over ? `${relayOnly ? "You chose to always use a TURN server." : "No direct way was found, so a server passes the data on."} It cannot read your files.` : "Data goes straight to the NAS, without a server between.") : phase === "offline" ? "Check that it is switched on and connected to the internet." : "Looking for a way to the NAS."}</p>
  </>;
}
/** In the place of the Wi-Fi icon, and used like it. */
export function LineMenu() {
  const phase = useNas((s) => s.phase), path = useNas((s) => s.path), down = useNas((s) => s.down), upward = useNas((s) => s.upward), [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null), text = phaseLabel(phase, path);
  useEffect(watchSpeed, []);
  useEffect(() => {
    if (!open) return;
    const f = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }, k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", f); window.addEventListener("keydown", k);
    return () => { window.removeEventListener("pointerdown", f); window.removeEventListener("keydown", k); };
  }, [open]);
  return <div className="line-m" ref={ref}>
    <button type="button" aria-label={text} title={text} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}><span><LineIcon />{word(phase, path)}{phase === "online" && <small className="line-s"><i>↑ {speed(upward)}</i><i>↓ {speed(down)}</i></small>}</span></button>
    {open && <div className="line-pop" role="dialog" aria-label="Connection"><LineInfo /><button type="button" onClick={() => { setOpen(false); useWM.getState().open("settings", { section: "network" }); }}>Connection Settings…</button></div>}
  </div>;
}

/** Progress of anything that takes longer than a moment. */
export function Transfers() {
  const list = useNas((s) => s.transfers), phase = useNas((s) => s.phase), [, tick] = useState(0);
  useEffect(() => { if (!list.length) return; const t = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(t); }, [list.length]);
  const slow = list.filter((t) => Date.now() - t.since > 700), lost = phase === "lost" || phase === "offline" || phase === "connecting";
  if (!slow.length && !lost) return null;
  return <div className="xfers" role="status">
    {lost && <div><b>{phase === "offline" ? "The NAS is offline" : "Reconnecting to the NAS…"}</b><small>What you do now is sent when the line is back.</small></div>}
    {slow.slice(0, 4).map((t) => { const pct = t.total ? Math.min(100, (t.done / t.total) * 100) : 0; return <div key={t.id}><span>{t.up ? <ArrowUp size={14} /> : <ArrowDown size={14} />}<b className="truncate">{baseName("/" + t.name)}</b><em>{Math.floor(pct)}%</em></span><i className="meter" role="progressbar" aria-valuenow={Math.floor(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={t.name}><i style={{ width: pct + "%" }} /></i></div>; })}
    {slow.length > 4 && <small>and {slow.length - 4} more</small>}
  </div>;
}
