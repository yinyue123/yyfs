"use client";
import { ChevronDown, ChevronUp, CircleDot, HardDrive, Image as Img, Info, Network, PaintBucket, PanelBottom, Share2, Users } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { APP_IDS } from "@/apps/meta";
import { FIXED, nameOf, pin, resetPinned, setPinned, TRAY_MAX, usePinned } from "@/lib/dock";
import { useEngine } from "@/lib/engine";
import { fmtSize } from "@/lib/fs";
import { DEVICE, NET, USERS } from "@/lib/mock";
import { isRemote, useNas } from "@/lib/nas";
import { ACCENTS, usePool, useSettings, useWin, WALLPAPERS } from "@/lib/store";
import { ConnectionSettings } from "@/components/Connection";
import { AppIcon } from "@/components/icons";
import { PinIcon } from "@/components/software";
import { AppShell, Btn, cx, Row, Segmented, Switch, TB } from "@/components/ui";

const SECTIONS = [["appearance", "Appearance", PaintBucket, "#6b6ff0"], ["wallpaper", "Wallpaper", Img, "#2fa7c9"], ["dock", "Dock", PanelBottom, "#4a5261"], ["ball", "Floating Ball", CircleDot, "#8a5cf6"], ["storage", "Storage", HardDrive, "#f07c1c"], ["network", "Network", Network, "#0a7aff"], ["sharing", "File Sharing", Share2, "#34a853"], ["users", "Users", Users, "#ee4c93"], ["about", "About", Info, "#7b7f87"]] as const;
const Group = ({ title, children, note }: { title?: string; children: ReactNode; note?: string }) => <section className="grp">{title && <h3>{title}</h3>}<div>{children}</div>{note && <p>{note}</p>}</section>;
const Line = ({ label, sub, children }: { label: ReactNode; sub?: string; children?: ReactNode }) => <div className="line"><span>{label}{sub && <small>{sub}</small>}</span>{children}</div>;
/** Choose and order the Dock's apps without dragging. */
function DockApps({ place }: { place: "dock" | "tray" }) {
  const ids = usePinned(place), software = useEngine((e) => e.software), full = place === "tray" && ids.length >= TRAY_MAX;
  const rest = [...APP_IDS.filter((a) => !(place === "dock" && FIXED.includes(a))), ...software.map((x) => "app:" + x.id)].filter((x) => !ids.includes(x));
  const move = (i: number, d: number) => { const l = [...ids]; [l[i], l[i + d]] = [l[i + d], l[i]]; setPinned(place, l); };
  const line = (id: string, i: number) => { const n = nameOf(id, software), on = i >= 0; return <div className="line pin-line" key={id}><PinIcon id={id} size={30} /><span className="grow">{n}</span>{on && <><TB label={`Move ${n} earlier`} disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={17} /></TB><TB label={`Move ${n} later`} disabled={i === ids.length - 1} onClick={() => move(i, 1)}><ChevronDown size={17} /></TB></>}<span style={{ opacity: !on && full ? 0.4 : 1 }}><Switch label={`${n} in the Dock`} on={on} onChange={(v) => pin(place, id, v)} /></span></div>; };
  return <>
    <Group title="In the Dock" note={place === "tray" ? `The bottom row of the home screen holds up to ${TRAY_MAX} apps.${full ? " Turn one off to add another." : ""}` : "Files, Launchpad and Trash are always there. You can also drag icons in the Dock to reorder them, or drag one out to remove it."}>{ids.length ? ids.map(line) : <Line label="No apps chosen" />}</Group>
    {rest.length > 0 && <Group title="More apps">{rest.map((x) => line(x, -1))}</Group>}
    <div className="grp pin-reset"><Btn onClick={() => resetPinned(place)}>Restore the original Dock</Btn></div></>;
}
const DEMO = "Sample figures. Live values come later.";

export default function Settings() {
  const { args, compact, mobile, setTitle } = useWin(), s = useSettings(), POOL = usePool(), [sec, setSec] = useState<string>(args.section ?? "appearance"), [detail, setDetail] = useState(!!args.section);
  const nasVersion = useNas((x) => x.version);
  useEffect(() => { if (args.section) { setSec(args.section); setDetail(true); } }, [args]);
  useEffect(() => setTitle("Settings"), [setTitle]);
  const cur = SECTIONS.find((x) => x[0] === sec)!;
  const body: Record<string, ReactNode> = {
    appearance: <>
      <Group title="Theme"><div className="themes">{(["light", "dark", "auto"] as const).map((t) => <button type="button" key={t} aria-pressed={s.theme === t} onClick={() => s.set({ theme: t })}><i className={"th-" + t} style={{ backgroundImage: `url(/wallpapers/${s.wallpaper}.jpg)` }}><b /></i>{{ light: "Light", dark: "Dark", auto: "Automatic" }[t]}</button>)}</div></Group>
      <Group title="Color"><Line label="Accent color"><div className="cc-accents">{(Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]).map((a) => <button type="button" key={a} aria-label={a} aria-pressed={s.accent === a} style={{ background: ACCENTS[a] }} onClick={() => s.set({ accent: a })} />)}</div></Line></Group>
      <Group title="Clock"><Line label="24-hour time"><Switch label="24-hour time" on={s.clock24} onChange={(clock24) => s.set({ clock24 })} /></Line></Group></>,
    wallpaper: <Group><div className="walls">{WALLPAPERS.map(([id, n]) => <button type="button" key={id} aria-pressed={s.wallpaper === id} onClick={() => s.set({ wallpaper: id })}><i style={{ backgroundImage: `url(/wallpapers/${id}.jpg)` }} />{n}</button>)}</div></Group>,
    dock: mobile ? <DockApps place="tray" /> : <><Group><Line label="Size"><input type="range" className="range w-36" min={36} max={76} value={s.dockSize} onChange={(e) => s.set({ dockSize: +e.target.value })} aria-label="Dock size" /></Line><Line label="Magnify icons under the pointer"><Switch label="Magnification" on={s.magnify} onChange={(magnify) => s.set({ magnify })} /></Line><Line label="Hide until the pointer reaches the edge"><Switch label="Auto-hide" on={s.autoHide} onChange={(autoHide) => s.set({ autoHide })} /></Line></Group><DockApps place="dock" /></>,
    ball: <Group note="On a phone, tap the ball to switch between windows or close the ones you don’t need. Drag it to either edge."><Line label="Show floating ball"><Switch label="Show floating ball" on={s.ball} onChange={(ball) => s.set({ ball })} /></Line><Line label="Size"><input type="range" className="range w-36" min={44} max={72} value={s.ballSize} onChange={(e) => s.set({ ballSize: +e.target.value })} aria-label="Ball size" /></Line><Line label="Side"><Segmented label="Side" value={s.ballPos.left ? "l" : "r"} onChange={(v) => s.set({ ballPos: { ...s.ballPos, left: v === "l" } })} options={[["l", "Left"], ["r", "Right"]]} /></Line></Group>,
    storage: isRemote() ? <Group title={POOL.name} note="The disk that holds your files."><div className="pool"><div><b>{fmtSize(POOL.total - POOL.used)} free</b><small>{fmtSize(POOL.used)} of {fmtSize(POOL.total)} used</small></div><i className="meter"><i style={{ width: (POOL.used / (POOL.total || 1)) * 100 + "%" }} /></i></div></Group> : <>
      <Group title={POOL.name} note={DEMO}><div className="pool"><div><b>{fmtSize(POOL.total - POOL.used)} free</b><small>{fmtSize(POOL.used)} of {fmtSize(POOL.total)} used, {POOL.level}</small></div><div className="stack">{POOL.usage.map(([n, v, c]) => <i key={n} title={`${n}: ${fmtSize(v)}`} style={{ width: (v / POOL.total) * 100 + "%", background: c }} />)}</div><ul>{POOL.usage.map(([n, v, c]) => <li key={n}><i style={{ background: c }} />{n}<span>{fmtSize(v)}</span></li>)}</ul></div></Group>
      <Group title="Drives">{POOL.disks.map(([n, z, t]) => <Line key={n} label={n} sub={`${z}, ${t} °C`}><span className="ok">Healthy</span></Line>)}</Group></>,
    network: isRemote() ? <ConnectionSettings /> : <Group title="Ethernet" note={DEMO}><Line label="Address"><code>{NET.ip}</code></Line><Line label="Subnet mask"><code>{NET.mask}</code></Line><Line label="Router"><code>{NET.gateway}</code></Line><Line label="DNS"><code>{NET.dns}</code></Line><Line label="Link speed"><code>{NET.speed}</code></Line></Group>,
    sharing: <Group note="These choices are remembered, but nothing is shared yet.">{[["smb", "SMB", "Windows, macOS and Linux"], ["nfs", "NFS", "Linux and media players"], ["webdav", "WebDAV", "Access over HTTPS"], ["ssh", "SSH and SFTP", "Command line access"], ["dlna", "DLNA", "Smart TVs"]].map(([k, l, sub]) => <Line key={k} label={l} sub={sub}><Switch label={l} on={!!s.services[k]} onChange={(v) => s.set({ services: { ...s.services, [k]: v } })} /></Line>)}</Group>,
    users: isRemote() ? <Group note="Accounts are made on the server: yyfs-hub adduser NAME"><Line label={s.user} sub="Signed in here" /></Group> : <Group note="Sample accounts. Adding and editing users needs the server.">{USERS.map(([n, r, c], i) => [i ? n : s.fullName || n, r, c]).map(([n, r, c]) => <div className="line" key={n}><span className="avatar" style={{ background: c }}>{n[0]}</span><span className="grow">{n}<small>{r}</small></span></div>)}</Group>,
    about: <><div className="about"><AppIcon id="files" size={92} /><h2>{s.serverName}</h2><small>{DEVICE.model}, version {nasVersion || DEVICE.version}</small></div><Group note={DEMO}><Line label="Name"><input className="field name" value={s.serverName} maxLength={24} aria-label="Server name" onChange={(e) => s.set({ serverName: e.target.value.replace(/\s/g, "-") })} onBlur={() => !s.serverName && s.set({ serverName: "yyfs" })} /></Line><Line label="Processor"><code>{DEVICE.cpu}</code></Line><Line label="Memory"><code>{DEVICE.memory}</code></Line><Line label="Storage"><code>{fmtSize(POOL.total)}</code></Line></Group><Group><Line label="Setup assistant" sub="Go through the welcome steps again"><Btn onClick={() => s.set({ setup: "again", setupStep: "" })}>Open</Btn></Line></Group></>,
  };
  return (
    <AppShell className="settings" sideTitle="Settings" title={cur[1]} detail={detail} onBack={() => setDetail(false)} sidebar={SECTIONS.map(([id, l, I, c]) => <Row key={id} active={!compact && sec === id} onClick={() => { setSec(id); setDetail(true); }} icon={<span className="chip" style={{ background: c }}><I size={14} /></span>}>{l}</Row>)}>
      <div className={cx("scroll", "set-body")}>{body[sec]}</div>
    </AppShell>
  );
}
