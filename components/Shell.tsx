"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { chooseUpload, importFiles, initFs, mkdir, uniquePath, useFs } from "@/lib/fs";
import { isRemote, probe, useNas } from "@/lib/nas";
import { APP_IDS } from "@/apps/meta";
import { openPath } from "@/lib/open";
import { showMenu, toast, useApplyTheme, useSettings, useViewport, useWM } from "@/lib/store";
import { Launchpad, MenuBar } from "./desktop";
import { Dock } from "./dock";
import { Transfers } from "./Connection";
import { ContextMenu, ControlCenter, FilePicker, Spotlight } from "./overlays";
import { FloatingBall, HomeBar, HomeScreen, StatusBar, Switcher } from "./phone";
import Setup from "./Setup";
import SignIn from "./SignIn";
import { RemoveDialog } from "./software";
import { ask, Tabs } from "./Tabs";
import { cx } from "./ui";
import { WindowFrame } from "./window";

export default function Shell() {
  const v = useViewport(), wm = useWM(), dark = useApplyTheme(), ready = useFs((s) => s.ready);
  const phase = useNas((s) => s.phase), user = useNas((s) => s.user), remote = isRemote();
  // The assistant sets up the sample server; a real one is set up on the NAS itself.
  const asked = useSettings((s) => s.setup), setup = remote ? "done" : asked, wallpaper = useSettings((s) => s.wallpaper);
  useEffect(() => { void probe(); Object.assign(window, { yyfsTabs: true }); }, []);
  useEffect(() => { if (phase === "demo" || phase === "online") void initFs(); }, [phase]);
  useEffect(() => { if (remote && user) useSettings.getState().set({ user }); }, [remote, user]);
  // The phone app shows one document or movie in a page of its own: #file=/Documents/Plan.docx, or #app=word for a new one
  // In newer versions of it these are tabs of one page: #in=tabs, with the same words for the first tab
  const [only] = useState(() => { const q = new URLSearchParams(typeof location === "undefined" ? "" : location.hash.slice(1)); if (q.get("in") === "tabs") return null; const file = q.get("file") ?? "", app = APP_IDS.find((a) => a === q.get("app")); return file || app ? { file, app } : null; });
  useEffect(() => {
    if (!only || !ready || !remote) return;
    if (only.app) useWM.getState().open(only.app); else if (useFs.getState().nodes[only.file]) openPath(only.file); else toast("This file is not there any more.");
    /** The app calls this before it closes the page. False: not saved. */
    Object.assign(window, { yyfsDone: async () => { for (const w of useWM.getState().wins) await useWM.getState().close(w.id); return !useWM.getState().wins.length; } });
  }, [only, ready, remote]);
  const [tabs] = useState(() => typeof location !== "undefined" && new URLSearchParams(location.hash.slice(1)).get("in") === "tabs"), loaded = tabs && ready && phase !== "login" && phase !== "pair";
  useEffect(() => {
    if (!loaded) return;
    const q = new URLSearchParams(location.hash.slice(1));
    // wait: the phone app loaded this page before someone needs it
    if (!q.has("wait")) void ask({ file: q.get("file") ?? undefined, app: q.get("app") ?? undefined, fresh: q.has("fresh") });
    Object.assign(window, { yyfsOpen: ask, yyfsDone: async () => { for (const w of useWM.getState().wins) await useWM.getState().close(w.id); return !useWM.getState().wins.length; } });
    return () => { Object.assign(window, { yyfsOpen: undefined, yyfsDone: undefined }); };
  }, [loaded]);
  /** The whole desktop inside the phone app, below its own title. */
  const [inside] = useState(() => typeof location !== "undefined" && new URLSearchParams(location.hash.slice(1)).get("in") === "app");
  // Keep state sensible when the layout flips between desktop and phone.
  useEffect(() => {
    const s = useWM.getState();
    useWM.setState({ expose: false, launchpad: false, control: false, ballOpen: false, menu: null, homeDy: 0, view: v.mobile && s.focused ? "app" : "home" });
  }, [v.mobile]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (useSettings.getState().setup !== "done" && !isRemote()) return;
      const s = useWM.getState();
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === "KeyK") { e.preventDefault(); useWM.setState({ spotlight: !s.spotlight }); }
      if (e.key === "F3") { e.preventDefault(); if (viewportMobile()) s.switcher(); else useWM.setState({ expose: !s.expose && s.wins.some((w) => !w.min) }); }
      if (e.altKey && e.code === "KeyW" && s.focused) { e.preventDefault(); void s.close(s.focused); }
      if (e.key === "Escape" && s.expose) useWM.setState({ expose: false });
    };
    const viewportMobile = () => window.innerWidth < 768;
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, []);
  if (phase === "probing") return null;
  if (remote && (!ready || phase === "login" || phase === "pair")) return <SignIn phone={v.mobile} />;
  if (!ready) return null;

  const m = v.mobile, inApp = m && wm.view === "app";
  const active = wm.wins.find((w) => w.id === wm.focused);
  const deskMenu = (e: React.MouseEvent) => showMenu(e, [
    { label: "New Folder in Documents", onClick: () => { mkdir(uniquePath("/Documents", "New Folder")); wm.open("files", { path: "/Documents" }); } },
    { label: "Upload to Downloads…", onClick: async () => { const p = await chooseUpload("/Downloads"); if (p.length) wm.open("files", { path: "/Downloads" }); } }, "-",
    { label: "Change Wallpaper…", onClick: () => wm.open("settings", { section: "wallpaper" }) }, { label: "Show All Windows", disabled: !wm.wins.some((w) => !w.min), onClick: () => useWM.setState({ expose: true }) },
  ]);
  return (
    <>
    <div inert={setup !== "done"} className={cx("os", (only || inside) && "only", m ? "is-phone" : "is-desk", wm.expose && "exposed", !m && wm.launchpad && "pad", m && wm.view)} style={{ "--vw": v.w + "px" } as CSSProperties}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
      onDrop={async (e) => { if (e.defaultPrevented || !e.dataTransfer.files.length) return; e.preventDefault(); const p = await importFiles(e.dataTransfer.files, "/Downloads"); toast(`${p.length} ${p.length === 1 ? "file" : "files"} added to Downloads`); }}>
      <div className="wall" style={{ backgroundImage: `url(/wallpapers/${wallpaper}.jpg)` }} onContextMenu={m ? undefined : deskMenu} onClick={() => useWM.setState({ expose: false })} />
      {m && <HomeScreen />}
      <div className="layer">{wm.wins.map((w) => <WindowFrame key={w.id} win={w} />)}</div>
      {m ? (
        <>
          {wm.view === "switcher" && <Switcher />}
          {tabs ? <Tabs /> : !only && !inside && <StatusBar light={!inApp || dark || active?.app === "terminal" || active?.app === "movies"} />}
          {!only && !tabs && <><HomeBar /><FloatingBall /></>}
        </>
      ) : (
        <><MenuBar />{wm.launchpad && <Launchpad />}<Dock /></>
      )}
      {wm.control && <ControlCenter />}
      {wm.spotlight && <Spotlight />}
      <FilePicker />
      <RemoveDialog />
      <ContextMenu />
      {remote && <Transfers />}
      {wm.toast && <div className="toast" role="status" key={wm.toast.id}>{wm.toast.text}</div>}
    </div>
    {setup !== "done" && <Setup phone={m} />}
    </>
  );
}
