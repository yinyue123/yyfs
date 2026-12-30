"use client";
import { useEffect, type CSSProperties } from "react";
import { chooseUpload, importFiles, initFs, mkdir, uniquePath, useFs } from "@/lib/fs";
import { ACCENTS, showMenu, toast, useDark, useSettings, useViewport, useWM } from "@/lib/store";
import { Dock, Launchpad, MenuBar } from "./desktop";
import { ContextMenu, ControlCenter, FilePicker, Spotlight } from "./overlays";
import { FloatingBall, HomeBar, HomeScreen, StatusBar, Switcher } from "./phone";
import { RemoveDialog } from "./software";
import { cx } from "./ui";
import { WindowFrame } from "./window";

export default function Shell() {
  const v = useViewport(), wm = useWM(), dark = useDark(), ready = useFs((s) => s.ready);
  const accent = useSettings((s) => s.accent), wallpaper = useSettings((s) => s.wallpaper);
  useEffect(() => { void initFs(); }, []);
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); document.documentElement.style.colorScheme = dark ? "dark" : "light"; }, [dark]);
  useEffect(() => { document.documentElement.style.setProperty("--accent", ACCENTS[accent]); }, [accent]);
  // Keep state sensible when the layout flips between desktop and phone.
  useEffect(() => {
    const s = useWM.getState();
    useWM.setState({ expose: false, launchpad: false, control: false, ballOpen: false, menu: null, homeDy: 0, view: v.mobile && s.focused ? "app" : "home" });
  }, [v.mobile]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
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
  if (!ready) return null;

  const m = v.mobile, inApp = m && wm.view === "app";
  const active = wm.wins.find((w) => w.id === wm.focused);
  const deskMenu = (e: React.MouseEvent) => showMenu(e, [
    { label: "New Folder in Documents", onClick: () => { mkdir(uniquePath("/Documents", "New Folder")); wm.open("files", { path: "/Documents" }); } },
    { label: "Upload to Downloads…", onClick: async () => { const p = await chooseUpload("/Downloads"); if (p.length) wm.open("files", { path: "/Downloads" }); } }, "-",
    { label: "Change Wallpaper…", onClick: () => wm.open("settings", { section: "wallpaper" }) }, { label: "Show All Windows", disabled: !wm.wins.some((w) => !w.min), onClick: () => useWM.setState({ expose: true }) },
  ]);
  return (
    <div className={cx("os", m ? "is-phone" : "is-desk", wm.expose && "exposed", !m && wm.launchpad && "pad", m && wm.view)} style={{ "--vw": v.w + "px" } as CSSProperties}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
      onDrop={async (e) => { if (e.defaultPrevented || !e.dataTransfer.files.length) return; e.preventDefault(); const p = await importFiles(e.dataTransfer.files, "/Downloads"); toast(`${p.length} ${p.length === 1 ? "file" : "files"} added to Downloads`); }}>
      <div className="wall" style={{ backgroundImage: `url(/wallpapers/${wallpaper}.jpg)` }} onContextMenu={m ? undefined : deskMenu} onClick={() => useWM.setState({ expose: false })} />
      {m && <HomeScreen />}
      <div className="layer">{wm.wins.map((w) => <WindowFrame key={w.id} win={w} />)}</div>
      {m ? (
        <>
          {wm.view === "switcher" && <Switcher />}
          <StatusBar light={!inApp || dark || active?.app === "terminal" || active?.app === "movies"} />
          <HomeBar />
          <FloatingBall />
        </>
      ) : (
        <><MenuBar />{wm.launchpad && <Launchpad />}<Dock /></>
      )}
      {wm.control && <ControlCenter />}
      {wm.spotlight && <Spotlight />}
      <FilePicker />
      <RemoveDialog />
      <ContextMenu />
      {wm.toast && <div className="toast" role="status" key={wm.toast.id}>{wm.toast.text}</div>}
    </div>
  );
}
