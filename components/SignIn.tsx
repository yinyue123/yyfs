"use client";
import { ArrowRight, HardDrive, KeyRound, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { join, login, logout, useNas } from "@/lib/nas";
import { useFs } from "@/lib/fs";
import { useSettings } from "@/lib/store";
import { Btn, cx, PasswordField } from "./ui";

/** Shown until the files are there: sign in, add the NAS, or wait for it. */
export default function SignIn({ phone }: { phone: boolean }) {
  const { phase, nas } = useNas(), noFiles = useFs((s) => s.error), wallpaper = useSettings((s) => s.wallpaper);
  const [user, setUser] = useState(""), [pass, setPass] = useState(""), [code, setCode] = useState(""), [asked, setAsked] = useState(false), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!user || !pass) return setErr("Fill in your user name and password.");
    if (asked && code.length !== 6) return setErr("The code has 6 digits.");
    setBusy(true); setErr("");
    const e = await login(user.trim(), pass, code);
    setBusy(false); setCode("");
    if (e?.code) return setAsked(true); // the password is right; this account has two-step login
    if (!asked || !e) setPass("");
    if (e) setErr(e.error); else setAsked(false);
  };
  const [joining, setJoining] = useState(() => /^#join=([0-9a-f]{32})$/.exec(location.hash)?.[1] ?? "");
  const leave = () => { history.replaceState(null, "", location.pathname); setJoining(""); };
  if (joining && (phase === "login" || phase === "connecting")) return <Join code={joining} phone={phone} wallpaper={wallpaper} done={leave} />;
  return (
    <div className={cx("setup", phone && "phone")} role="dialog" aria-modal="true" aria-label="Sign in">
      <div className="su-wall" style={{ backgroundImage: `url(/wallpapers/${wallpaper}.jpg)` }} />
      <form className="su-panel signin" noValidate onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        <div className="su-body">
          <span className="su-ico" style={{ background: phase === "pair" ? "#6b6ff0" : "#0a7aff" }}>{phase === "pair" ? <HardDrive size={32} color="#fff" strokeWidth={1.8} /> : <Server size={32} color="#fff" strokeWidth={1.8} />}</span>
          {phase === "login" ? <>
            <h1>{asked ? "One more step" : "Sign in"}</h1><p className="su-sub">{asked ? "Enter the code from your authenticator app." : "Use your user name and password."}</p>
            <div className="su-main">
              {!asked ? <><label className="su-lab">User name<input className="field" autoFocus value={user} autoCapitalize="off" autoComplete="username" spellCheck={false} onChange={(e) => setUser(e.target.value)} /></label>
              <PasswordField label="Password" value={pass} autoComplete="current-password" onChange={(e) => setPass(e.target.value)} /></> :
              <label className="su-lab">Code<input className="field" autoFocus value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>}
            </div></> : phase === "pair" ? <Pair /> : phase === "offline" ? <>
            <h1>{nas || "Your NAS"} is offline</h1><p className="su-sub">Check that it is switched on and connected to the internet. This page continues by itself.</p></> : noFiles && phase === "online" ? <>
            <h1>Your files cannot be shown</h1><p className="su-sub" role="alert">{nas || "The NAS"} says: {noFiles}</p><p className="su-note">More is in its log: journalctl -u yyfsd. This page goes on trying.</p></> : <>
            <h1>Connecting</h1><p className="su-sub" role="status">Looking for the best way to {nas || "your NAS"}…</p><span className="spin signin-spin" /></>}
        </div>
        {err && <p className="su-err" role="alert">{err}</p>}
        <div className="su-foot">{phase === "login" && asked && <Btn onClick={() => { setAsked(false); setPass(""); setCode(""); setErr(""); }}>Back</Btn>}{phase === "login" ? <Btn primary type="submit" disabled={busy}>{busy ? "Checking…" : "Sign in"}<ArrowRight size={15} className="inline ml-1" /></Btn> : <Btn onClick={() => void logout()}>Sign out</Btn>}</div>
      </form>
    </div>
  );
}
function Pair() {
  const [code, setCode] = useState(""), [err, setErr] = useState("");
  useEffect(() => {
    let dead = false;
    const make = () => fetch("/api/v1/enroll/codes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "" }) })
      .then((r) => { if (!r.ok) throw new Error(); return r.json(); }).then((j: { code: string }) => { if (!dead) { setCode(j.code); setErr(""); } }).catch(() => { if (!dead) setErr("The server gave no code. Reload the page to try again."); });
    void make();
    const t = setInterval(() => void make(), 9 * 60_000); // a code lasts 10 minutes
    return () => { dead = true; clearInterval(t); };
  }, []);
  return <><h1>Add your NAS</h1><p className="su-sub">Run this on the NAS. This page continues when it is connected.</p>
    <div className="su-main"><code className="signin-cmd">{code ? `yyfsd pair ${location.origin} ${code}` : err || "…"}</code><p className="su-note">Then start or restart yyfsd. The command works once, for 10 minutes.</p><p className="su-note">Using someone else’s NAS? Ask its owner to add you. This page then continues by itself.</p></div></>;
}
/** Opened from an invitation link: choose a password. */
function Join({ code, phone, wallpaper, done }: { code: string; phone: boolean; wallpaper: string; done: () => void }) {
  const [who, setWho] = useState<{ user?: string; error?: string }>({}), [pass, setPass] = useState(""), [again, setAgain] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { void join(code).then(setWho); }, [code]);
  const submit = async () => {
    if (pass.length < 6) return setErr("Use at least 6 characters for the password.");
    if (pass !== again) return setErr("The two passwords are different.");
    setBusy(true); setErr("");
    const r = await join(code, pass);
    setBusy(false);
    if (r.error) setErr(r.error); else done();
  };
  return (
    <div className={cx("setup", phone && "phone")} role="dialog" aria-modal="true" aria-label="Join">
      <div className="su-wall" style={{ backgroundImage: `url(/wallpapers/${wallpaper}.jpg)` }} />
      <form className="su-panel signin" noValidate onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        <div className="su-body">
          <span className="su-ico" style={{ background: "#34a853" }}><KeyRound size={32} color="#fff" strokeWidth={1.8} /></span>
          {who.error ? <><h1>This link does not work</h1><p className="su-sub">{who.error}</p></> : !who.user ? <span className="spin signin-spin" /> : <>
            <h1>Welcome, {who.user}</h1><p className="su-sub">Choose a password.</p>
            <div className="su-main">
              <input type="text" className="sr-only" readOnly tabIndex={-1} aria-hidden autoComplete="username" value={who.user} />
              <PasswordField label="Password" value={pass} autoComplete="new-password" onChange={(e) => setPass(e.target.value)} />
              <PasswordField label="Password again" value={again} autoComplete="new-password" onChange={(e) => setAgain(e.target.value)} />
            </div></>}
        </div>
        {err && <p className="su-err" role="alert">{err}</p>}
        <div className="su-foot">{who.error ? <Btn onClick={done}>Go to sign in</Btn> : <Btn primary type="submit" disabled={busy || !who.user}>{busy ? "Saving…" : "Start"}<ArrowRight size={15} className="inline ml-1" /></Btn>}</div>
      </form>
    </div>
  );
}
