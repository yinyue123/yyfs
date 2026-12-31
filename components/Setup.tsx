"use client";
import { AppWindow, ArrowRight, Check, ChevronLeft, CircleDot, Clock, Eye, EyeOff, HardDrive, LayoutGrid, Newspaper, PackagePlus, PaintBucket, PanelBottom, Search, Server, Share2, ShieldAlert, Sparkles, UserRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CATALOG } from "@/lib/catalog";
import { quickInstall, useEngine } from "@/lib/engine";
import { fmtSize } from "@/lib/fs";
import { LEVELS, POOL, type Level } from "@/lib/mock";
import { ACCENTS, useSettings, WALLPAPERS } from "@/lib/store";
import { useNow, useTime } from "./desktop";
import { SoftIcon } from "./software";
import { Btn, cx, Switch } from "./ui";

/** Apps that work without choosing a password first. */
const PICKS = ["jellyfin", "nextcloud", "home-assistant", "navidrome", "stirling-pdf", "memos", "audiobookshelf", "freshrss"];
const SHARES = [["smb", "Windows and Mac file sharing", "SMB. The usual choice for computers at home"], ["webdav", "Web access", "WebDAV. Open files from other apps over HTTPS"], ["dlna", "Smart TVs", "DLNA. Play films and music on a TV"], ["nfs", "Linux and media players", "NFS"], ["ssh", "Command line", "SSH and SFTP. For advanced use"]] as const;
const STEPS = ["hello", "name", "time", "account", "drives", "sharing", "look", "apps", "tips"] as const;
type Step = (typeof STEPS)[number];
const HEAD: Record<Exclude<Step, "hello">, [typeof Server, string, string, string]> = {
  name: [Server, "#0a7aff", "Name your server", "This is how it appears to other devices on your network."],
  time: [Clock, "#f07c1c", "Set the time zone", "Used for the clock and date."],
  account: [UserRound, "#ee4c93", "Create your account", "This account manages the server."],
  drives: [HardDrive, "#6b6ff0", "Set up your drives", `${POOL.disks.length} drives of ${POOL.disks[0][1]} are combined into one space.`],
  sharing: [Share2, "#34a853", "Share files at home", "Choose how your other devices reach this server."],
  look: [PaintBucket, "#8a5cf6", "Choose your look", "The background changes as you pick."],
  apps: [PackagePlus, "#1a62f0", "Add some apps", "They install while you look around. The App Store has more."],
  tips: [Sparkles, "#f2a51f", "You’re all set", "A few things worth knowing."],
};
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones = (now: string) => [...new Set([now, zone(), "UTC", ...Intl.supportedValuesOf("timeZone")])].sort();
const userFrom = (n: string) => n.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "").slice(0, 20);

const Card = ({ on, onClick, children, className }: { on: boolean; onClick: () => void; children: ReactNode; className?: string }) => <button type="button" className={cx("su-card", className)} aria-pressed={on} onClick={onClick}>{children}<span className="su-tick">{on && <Check size={13} strokeWidth={3.2} />}</span></button>;
const Tip = ({ icon: I, title, children }: { icon: typeof Server; title: string; children: ReactNode }) => <li><I size={26} strokeWidth={1.7} /><span><b>{title}</b>{children}</span></li>;

function Hello({ again, onStart, onSkip }: { again: boolean; onStart: () => void; onSkip: () => void }) {
  return (
    <div className="su-hello">
      <svg viewBox="0 0 356 150" role="img" aria-label="hello"><path pathLength={1} d="M16 116C46 102 80 64 80 34C80 14 63 14 59 38C55 66 51 94 47 121C52 94 65 71 81 71C96 71 90 90 87 103C84 118 92 124 105 118C126 109 143 95 143 82C143 69 123 68 118 89C113 111 125 123 141 120C168 114 192 66 192 36C192 15 175 15 171 39C166 68 162 90 164 105C166 121 176 123 186 117C212 103 236 66 236 36C236 15 219 15 215 39C210 68 206 90 208 105C210 121 221 123 232 114C246 102 250 72 276 72C254 72 248 121 274 121C301 121 302 73 276 72C284 86 306 88 336 74" /></svg>
      <div className="su-rise"><p>{again ? "Go through your choices again. Nothing changes until you change it." : "Your server is ready. Let’s set it up together."}</p>
        <button type="button" className="su-go" autoFocus onClick={onStart}>Get started<ArrowRight size={19} /></button>
        <button type="button" className="su-skip" onClick={onSkip}>{again ? "Cancel" : "Skip setup"}</button>
        {!again && <Link href="/news" className="su-learn"><Newspaper size={17} />Still choosing hardware or software? Read the guides</Link>}</div>
    </div>
  );
}

/** First-run assistant. Covers the whole screen; the desktop waits underneath. */
export default function Setup({ phone }: { phone: boolean }) {
  const s = useSettings(), again = s.setup === "again", installed = useEngine((e) => e.software), time = useTime(useNow());
  // The drive pool already holds files when setup is opened again, so it is not offered then.
  const steps = STEPS.filter((x) => !again || x !== "drives");
  const saved = steps.find((x) => x === s.setupStep) ?? "hello", [step, setStep] = useState<Step>(saved), [back, setBack] = useState(false), [bye, setBye] = useState(false);
  const [name, setName] = useState(s.serverName), [full, setFull] = useState(s.fullName), [user, setUser] = useState(s.fullName ? s.user : ""), [pass, setPass] = useState(""), [pass2, setPass2] = useState(""), [show, setShow] = useState(false);
  const [raid, setRaid] = useState<Level>(s.raid), [apps, setApps] = useState<string[]>([]), [err, setErr] = useState("");
  const head = useRef<HTMLHeadingElement>(null), i = steps.indexOf(step);
  const [offer] = useState(() => CATALOG.filter((a) => PICKS.includes(a.id) && !installed.some((x) => x.id === a.id)).sort((a, b) => PICKS.indexOf(a.id) - PICKS.indexOf(b.id)));
  useEffect(() => { head.current?.focus(); }, [step]);

  const go = (to: Step) => { setErr(""); setBack(steps.indexOf(to) < i); setStep(to); s.set({ setupStep: to }); };
  const leave = () => { if (bye) return; setBye(true); setTimeout(() => useSettings.getState().set({ setup: "done", setupStep: "" }), 650); };
  const next = () => {
    if (step === "name") {
      if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i.test(name)) return setErr("Use letters, digits and hyphens, starting and ending with a letter or digit.");
      s.set({ serverName: name });
    }
    if (step === "account") {
      const u = user || userFrom(full);
      if (!full.trim()) return setErr("Enter your name.");
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(u)) return setErr("The user name must start with a letter and use only a–z, digits, hyphens and underscores.");
      if (!(again && !pass && !pass2)) {
        if (pass.length < 6) return setErr("Use at least 6 characters for the password.");
        if (pass !== pass2) return setErr("The two passwords are different.");
      }
      s.set({ fullName: full.trim(), user: u }); setUser(u); setPass(""); setPass2("");
    }
    if (step === "drives") s.set({ raid });
    if (step === "tips") { apps.forEach(quickInstall); return leave(); }
    go(steps[i + 1]);
  };

  const pct = pass.length < 6 ? 0 : Math.min(3, 1 + +(pass.length > 11) + +(/[^a-z]/i.test(pass) && /[a-z]/i.test(pass)));
  const size = CATALOG.filter((a) => apps.includes(a.id)).reduce((n, a) => n + a.mb * 1e6, 0);
  const body: Record<Exclude<Step, "hello">, ReactNode> = {
    name: <><label className="su-lab">Server name<input className="field" value={name} maxLength={24} autoCapitalize="off" autoComplete="off" spellCheck={false} onChange={(e) => { setName(e.target.value.replace(/\s/g, "-")); setErr(""); }} /></label>
      <p className="su-note">Computers at home will find it as <b>{name || "…"}.local</b></p></>,
    time: <><div className="su-time">{time}</div><div className="su-list"><label className="line"><span>Time zone</span><select value={s.tz || zone()} onChange={(e) => s.set({ tz: e.target.value })}>{zones(s.tz || zone()).map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}</select></label>
      <div className="line"><span>24-hour time</span><Switch label="24-hour time" on={s.clock24} onChange={(clock24) => s.set({ clock24 })} /></div></div></>,
    account: <><label className="su-lab">Full name<input className="field" value={full} maxLength={40} autoComplete="name" onChange={(e) => { setFull(e.target.value); setErr(""); }} /></label>
      <label className="su-lab">User name<input className="field" value={user} placeholder={userFrom(full)} maxLength={32} autoCapitalize="off" autoComplete="username" spellCheck={false} onChange={(e) => { setUser(e.target.value); setErr(""); }} /></label>
      <div className="su-two"><label className="su-lab">Password<span className="su-pass"><input className="field" type={show ? "text" : "password"} value={pass} autoComplete="new-password" onChange={(e) => { setPass(e.target.value); setErr(""); }} /><button type="button" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button></span></label>
        <label className="su-lab">Password again<input className="field" type={show ? "text" : "password"} value={pass2} autoComplete="new-password" onChange={(e) => { setPass2(e.target.value); setErr(""); }} /></label></div>
      <div className="su-meter" data-s={pct}><i /><i /><i /><span>{pass ? ["Too short", "Fair", "Good", "Strong"][pct] : again ? "Leave empty to keep your password" : "At least 6 characters"}</span></div>
      <p className="su-note">Preview: the password is only checked, not saved. Sign-in starts once the server is connected.</p></>,
    drives: <><div className="su-cards" role="group" aria-label="Protection">{(Object.keys(LEVELS) as Level[]).map((l) => { const L = LEVELS[l]; return <Card key={l} on={raid === l} onClick={() => setRaid(l)}><b>{L.title}{l === "raid5" && <em>Recommended</em>}</b><small>{L.safe}</small><span className="su-cap">{fmtSize(L.total)}<small>{L.name}</small></span></Card>; })}</div>
      {raid === "raid0" ? <p className="su-warn"><ShieldAlert size={17} />One broken drive means everything is lost. Only use this for files you have elsewhere.</p> : <p className="su-note">Preview: these are sample drives and nothing is erased. On a real server, this step erases them.</p>}</>,
    sharing: <><div className="su-list">{SHARES.map(([k, l, sub]) => <div className="line" key={k}><span>{l}<small>{sub}</small></span><Switch label={l} on={!!s.services[k]} onChange={(v) => s.set({ services: { ...s.services, [k]: v } })} /></div>)}</div><p className="su-note">Your choices are remembered. Sharing starts once the server is connected.</p></>,
    look: <><div className="themes">{(["light", "dark", "auto"] as const).map((t) => <button type="button" key={t} aria-pressed={s.theme === t} onClick={() => s.set({ theme: t })}><i className={"th-" + t} style={{ backgroundImage: `url(/wallpapers/${s.wallpaper}.jpg)` }}><b /></i>{{ light: "Light", dark: "Dark", auto: "Automatic" }[t]}</button>)}</div>
      <div className="su-walls">{WALLPAPERS.map(([id, n]) => <button type="button" key={id} aria-label={`${n} wallpaper`} title={n} aria-pressed={s.wallpaper === id} onClick={() => s.set({ wallpaper: id })} style={{ backgroundImage: `url(/wallpapers/${id}.jpg)` }} />)}</div>
      <div className="su-acc"><span>Color</span><div className="cc-accents">{(Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]).map((a) => <button type="button" key={a} aria-label={a} aria-pressed={s.accent === a} style={{ background: ACCENTS[a] }} onClick={() => s.set({ accent: a })} />)}</div></div></>,
    apps: offer.length ? <><div className="su-cards apps" role="group" aria-label="Apps">{offer.map((a) => <Card key={a.id} on={apps.includes(a.id)} onClick={() => setApps((l) => (l.includes(a.id) ? l.filter((x) => x !== a.id) : [...l, a.id]))}><SoftIcon of={a} size={42} /><span className="su-app"><b>{a.name}</b><small>{a.tagline}</small></span></Card>)}</div><p className="su-note" aria-live="polite">{apps.length ? `${apps.length} selected, ${fmtSize(size)} to download (simulated in this preview)` : "Nothing selected. You can add apps any time."}</p></> : <p className="su-note">You already have all the suggested apps.</p>,
    tips: <ul className="su-tips">{phone ? <><Tip icon={CircleDot} title="The floating ball">Tap it to switch between windows or close the ones you don’t need. Drag it to either edge.</Tip><Tip icon={LayoutGrid} title="Go home">Swipe up from the bottom of the screen.</Tip><Tip icon={AppWindow} title="Delete an app">Press and hold its icon on the home screen.</Tip></>
      : <><Tip icon={PanelBottom} title="The Dock">Your apps are at the bottom. The grid icon shows all of them.</Tip><Tip icon={Search} title="Find anything">Press {/Mac|iP/.test(navigator.platform) ? "⌘ K" : "Ctrl K"} to search apps and files.</Tip><Tip icon={AppWindow} title="Arrange windows">Drag a window to the left or right edge to fill half the screen. F3 shows them all.</Tip></>}
      <Tip icon={Server} title={s.serverName}>{again ? "" : `${LEVELS[s.raid].name}, ${fmtSize(LEVELS[s.raid].total)}. `}{apps.length ? `${apps.length} ${apps.length === 1 ? "app starts" : "apps start"} installing when you continue.` : "Change any of this later in Settings. The Tips app has more to discover."}</Tip></ul>,
  };
  const H = step === "hello" ? null : HEAD[step], I = H?.[0] ?? Server;
  return (
    <div className={cx("setup", phone && "phone", bye && "bye", step === "hello" && "greet")} role="dialog" aria-modal="true" aria-label="Setup assistant">
      <div className="su-wall" style={{ backgroundImage: `url(/wallpapers/${s.wallpaper}.jpg)` }} />
      {!H ? <Hello again={again} onStart={() => go(steps[1])} onSkip={leave} /> : (
        <form className="su-panel" noValidate onSubmit={(e) => { e.preventDefault(); if (!bye) next(); }}>
          <div className="su-top">{phone && <button type="button" className="su-back" onClick={() => go(steps[i - 1])}><ChevronLeft size={24} strokeWidth={2.3} />Back</button>}<div className="su-dots" role="img" aria-label={`Step ${i} of ${steps.length - 1}`}>{steps.slice(1).map((x, k) => <i key={x} className={cx(k < i && "on")} />)}</div></div>
          <div className={cx("su-body", back && "rev")} key={step}>
            <span className="su-ico" style={{ background: H[1] }}><I size={32} color="#fff" strokeWidth={1.8} /></span>
            <h1 ref={head} tabIndex={-1}>{H[2]}</h1><p className="su-sub">{H[3]}</p>
            <div className="su-main">{body[step as Exclude<Step, "hello">]}</div>
          </div>
          {err && <p className="su-err" role="alert">{err}</p>}
          <div className="su-foot">{!phone && <Btn onClick={() => go(steps[i - 1])}>Back</Btn>}<Btn primary type="submit">{step === "tips" ? "Start using " + s.serverName : step === "apps" && !apps.length ? "Continue without apps" : "Continue"}</Btn></div>
        </form>
      )}
    </div>
  );
}
