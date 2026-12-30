"use client";
import { ArrowRight, HardDrive, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { login, logout, useNas } from "@/lib/nas";
import { useSettings } from "@/lib/store";
import { Btn, cx } from "./ui";

/** Shown until the files are there: sign in, add the NAS, or wait for it. */
export default function SignIn({ phone }: { phone: boolean }) {
  const { phase, nas } = useNas(), wallpaper = useSettings((s) => s.wallpaper);
  const [user, setUser] = useState(""), [pass, setPass] = useState(""), [code, setCode] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!user || !pass || code.length !== 6) return setErr("Fill in all three fields. The code has 6 digits.");
    setBusy(true); setErr("");
    const e = await login(user.trim(), pass, code);
    setBusy(false); setPass(""); setCode("");
    if (e) setErr(e);
  };
  return (
    <div className={cx("setup", phone && "phone")} role="dialog" aria-modal="true" aria-label="Sign in">
      <div className="su-wall" style={{ backgroundImage: `url(/wallpapers/${wallpaper}.jpg)` }} />
      <form className="su-panel signin" noValidate onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        <div className="su-body">
          <span className="su-ico" style={{ background: phase === "pair" ? "#6b6ff0" : "#0a7aff" }}>{phase === "pair" ? <HardDrive size={32} color="#fff" strokeWidth={1.8} /> : <Server size={32} color="#fff" strokeWidth={1.8} />}</span>
          {phase === "login" ? <>
            <h1>Sign in</h1><p className="su-sub">Use your password and the code from your authenticator app.</p>
            <div className="su-main">
              <label className="su-lab">User name<input className="field" autoFocus value={user} autoCapitalize="off" autoComplete="username" spellCheck={false} onChange={(e) => setUser(e.target.value)} /></label>
              <label className="su-lab">Password<input className="field" type="password" value={pass} autoComplete="current-password" onChange={(e) => setPass(e.target.value)} /></label>
              <label className="su-lab">Code<input className="field" value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>
            </div></> : phase === "pair" ? <Pair /> : phase === "offline" ? <>
            <h1>{nas || "Your NAS"} is offline</h1><p className="su-sub">Check that it is switched on and connected to the internet. This page continues by itself.</p></> : <>
            <h1>Connecting</h1><p className="su-sub" role="status">Looking for the best way to {nas || "your NAS"}…</p><span className="spin signin-spin" /></>}
        </div>
        {err && <p className="su-err" role="alert">{err}</p>}
        <div className="su-foot">{phase === "login" ? <Btn primary type="submit" disabled={busy}>{busy ? "Checking…" : "Sign in"}<ArrowRight size={15} className="inline ml-1" /></Btn> : <Btn onClick={() => void logout()}>Sign out</Btn>}</div>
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
    <div className="su-main"><code className="signin-cmd">{code ? `yyfsd pair ${location.origin} ${code}` : err || "…"}</code><p className="su-note">Then start or restart yyfsd. The command works once, for 10 minutes.</p></div></>;
}
