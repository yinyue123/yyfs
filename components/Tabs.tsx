"use client";
import { LayoutGrid, Monitor, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { APP_IDS, APPS } from "@/apps/meta";
import { useFs } from "@/lib/fs";
import { openPath } from "@/lib/open";
import { closeHooks, toast, useWM } from "@/lib/store";
import { WinIcon } from "./software";
import { cx } from "./ui";

/** What the phone app asks for: a file, an app, or with neither the desktop itself. */
export type Ask = { file?: string; app?: string; fresh?: boolean };
/** The desktop is a tab too. `used`: something was open, so an empty bar means that all was closed. */
const useTabs = create<{ desk: boolean; used: boolean }>(() => ({ desk: false, used: false }));
/** The phone app listens to: tabs, notabs, home, close. */
const tell = (m: string) => (window as unknown as { webkit?: { messageHandlers?: { yyfs?: { postMessage: (m: string) => void } } } }).webkit?.messageHandlers?.yyfs?.postMessage(m);
const TEXTS = ["word", "excel", "ppt", "text", "code"];

export async function ask(a: Ask) {
  const app = APP_IDS.find((x) => x === a.app), wm = useWM.getState();
  if (app) wm.open(app, {}, a.fresh);
  else if (a.file) {
    for (let i = 0; i < 25 && !useFs.getState().nodes[a.file]; i++) await new Promise((r) => setTimeout(r, 200)); // it may be new
    if (useFs.getState().nodes[a.file]) openPath(a.file); else toast("This file is not there any more.");
  }
  if (!useWM.getState().wins.length || (!app && !a.file)) { useTabs.setState({ desk: true }); wm.home(); }
  useTabs.setState({ used: true });
}

/** Open apps as tabs, like in a browser; in the phone app they are at the place of the status bar. */
export function Tabs() {
  const { desk, used } = useTabs(), { wins, view, focused, focus, home } = useWM(), bar = useRef<HTMLDivElement>(null), [busy, setBusy] = useState("");
  const on = view === "home" ? "desk" : focused;
  useEffect(() => { tell("tabs"); return () => tell("notabs"); }, []);
  // An app went away by itself, or the last tab was closed.
  useEffect(() => {
    if (!used || view !== "home" || desk) return;
    const next = [...wins].sort((a, b) => b.z - a.z)[0];
    if (next) focus(next.id); else { useTabs.setState({ used: false }); tell("close"); }
  }, [used, view, desk, wins, focus]);
  useEffect(() => { bar.current?.querySelector(".on")?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" }); }, [on, wins.length]);
  const close = async (id: string) => {
    const i = wins.findIndex((w) => w.id === id), next = wins[i + 1] ?? wins[i - 1];
    setBusy(id);
    await useWM.getState().close(id);
    setBusy("");
    if (on === id && next && !useWM.getState().wins.some((w) => w.id === id)) focus(next.id);
  };
  const leave = () => { for (const w of wins) if (TEXTS.includes(w.app)) void Promise.resolve(closeHooks.get(w.id)?.()).catch(() => {}); tell("home"); };
  const closeDesk = () => { useTabs.setState({ desk: false }); };
  return (
    <div className="ptabs">
      <button type="button" className="ptabs-b" aria-label="Home" onClick={leave}><LayoutGrid size={19} /></button>
      <div className="ptabs-l" role="tablist" ref={bar}>
        {desk && <div className={cx("ptab", on === "desk" && "on")}><button type="button" role="tab" aria-selected={on === "desk"} onClick={home}><Monitor size={17} /><span>Desktop</span></button><button type="button" className="x" aria-label="Close Desktop" onClick={closeDesk}><X size={15} strokeWidth={2.5} /></button></div>}
        {wins.map((w) => {
          const name = w.title || APPS[w.app].name;
          return <div key={w.id} className={cx("ptab", on === w.id && "on")}><button type="button" role="tab" aria-selected={on === w.id} onClick={() => focus(w.id)}><WinIcon win={w} size={18} /><span>{name}</span></button><button type="button" className="x" disabled={busy === w.id} aria-label={`Close ${name}`} onClick={() => void close(w.id)}><X size={15} strokeWidth={2.5} /></button></div>;
        })}
      </div>
      <button type="button" className="ptabs-b" aria-label="New tab" onClick={() => { useTabs.setState({ desk: true }); home(); }}><Plus size={21} /></button>
    </div>
  );
}
