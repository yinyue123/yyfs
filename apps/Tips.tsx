"use client";
import { AppWindow, BookOpen, Check, ChevronLeft, ChevronRight, FolderOpen, Keyboard, LayoutGrid, PaintBucket, Smartphone } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useSettings, useWin, useWM } from "@/lib/store";
import { AppShell, Btn, cx, Row, TB } from "@/components/ui";

const wm = () => useWM.getState(), MOD = typeof navigator !== "undefined" && /Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl";
type Tip = { id: string; title: string; text: string; art: string; act?: [string, (win: string) => void] };
type Group = { id: string; name: string; icon: typeof BookOpen; color: string; tips: Tip[] };
const start = (phone: boolean): Tip[] => [
  { id: "dock", art: phone ? "home" : "dock", title: phone ? "Everything starts on the home screen" : "Your apps live in the Dock", text: phone ? "Tap an icon to open it. Press and hold one to add it to the row at the bottom, or take it out." : "Drag icons to reorder them, or drag one out to remove it. Right-click an open app to keep it there.", act: ["Change the Dock", () => wm().open("settings", { section: "dock" })] },
  { id: "search", art: "search", title: "Find anything", text: phone ? "Tap Search on the home screen to look through apps and files together." : `Press ${MOD} K anywhere to search apps and files together.`, act: ["Try search", () => useWM.setState({ spotlight: true })] },
  { id: "control", art: "control", title: "Quick settings are one tap away", text: phone ? "Tap the symbols at the top right for dark mode, the wallpaper and more." : "Click the clock at the top right for dark mode, the wallpaper and more.", act: ["Open it", () => useWM.setState({ control: true })] },
];
const groups = (phone: boolean): Group[] => [
  { id: "start", name: "Get started", icon: BookOpen, color: "#f2a51f", tips: start(phone) },
  phone ? { id: "phone", name: "Getting around", icon: Smartphone, color: "#8a5cf6", tips: [
    { id: "ball", art: "ball", title: "The floating ball holds your windows", text: "Tap it to switch to another window, or close the ones you don’t need. Drag it to either edge of the screen.", act: ["Change the ball", () => wm().open("settings", { section: "ball" })] },
    { id: "swipe", art: "swipe", title: "Swipe up to go home", text: "Swipe up from the bottom edge. Keep going further up to see all open windows.", act: ["Show all windows", () => wm().switcher()] },
    { id: "hold", art: "hold", title: "Press and hold for more", text: "Hold an icon or a file for its menu. This is also how you delete an app you installed." } ] }
  : { id: "windows", name: "Windows", icon: AppWindow, color: "#0a7aff", tips: [
    { id: "snap", art: "snap", title: "Put two windows side by side", text: "Drag a window to the left or right edge and let go. It fills that half of the screen.", act: ["Move this window left", (w) => wm().setMax(w, "left")] },
    { id: "expose", art: "expose", title: "See every window at once", text: "Press F3. Click the one you want to bring it to the front.", act: ["Show all windows", () => useWM.setState({ expose: true })] },
    { id: "fill", art: "fill", title: "Give one window the whole screen", text: "Double-click the bar at the top of a window. Double-click again to go back.", act: ["Fill the screen", (w) => wm().setMax(w, "full")] } ] },
  { id: "files", name: "Files", icon: FolderOpen, color: "#2f8df5", tips: [
    { id: "upload", art: "upload", title: phone ? "Add files from your phone" : "Drop files anywhere", text: phone ? "Open Files and use the upload button to add photos and documents." : "Drag files from your computer onto the desktop to add them to Downloads, or into a folder to put them there.", act: ["Open Files", () => wm().open("files")] },
    { id: "office", art: "office", title: "Edit Word, Excel and PowerPoint files", text: "Open a document from Files and start typing. Changes are saved as you work.", act: ["Open Word", () => wm().open("word")] },
    { id: "trash", art: "trash", title: "Deleted by mistake?", text: "Files you delete go to the Trash first. Open it in Files to put them back.", act: ["Open the Trash", () => wm().open("files", { path: "/.Trash" })] } ] },
  { id: "apps", name: "Apps", icon: LayoutGrid, color: "#1a62f0", tips: [
    { id: "store", art: "store", title: "Add an app in two steps", text: "Choose Get, then Install. The progress shows on the icon while you do something else.", act: ["Open App Store", () => wm().open("store")] },
    { id: "own", art: "own", title: "Bring your own software", text: "Any Docker image works. Enter its name or upload a file, then choose the ports and folders.", act: ["Install your own", () => wm().open("store", { section: "custom" })] },
    { id: "monitor", art: "monitor", title: "See what is keeping the server busy", text: "Monitor shows the processor, memory, network and drives, now and over the last 30 days.", act: ["Open Monitor", () => wm().open("monitor")] },
    { id: "news", art: "news", title: "Not sure which app to use?", text: "News has guides for films, photos, a smart home and more, and helps you choose hardware.", act: ["Read the guides", () => wm().open("news", { section: "software" })] } ] },
  { id: "look", name: "Make it yours", icon: PaintBucket, color: "#ee4c93", tips: [
    { id: "wall", art: "wall", title: "Change the wallpaper", text: phone ? "Six wallpapers come with the system. Each one works in light and dark mode." : "Right-click the desktop and choose Change Wallpaper.", act: ["Choose a wallpaper", () => wm().open("settings", { section: "wallpaper" })] },
    { id: "dark", art: "dark", title: "Easier on the eyes at night", text: "Choose Automatic to follow your device, or stay in light or dark.", act: ["Switch now", () => { const s = useSettings.getState(); s.set({ theme: document.documentElement.classList.contains("dark") ? "light" : "dark" }); }] } ] },
];
const KEYS: [string, string][] = [[`${MOD} K`, "Search"], ["F3", "Show all windows"], ["Alt W", "Close the front window"], ["Esc", "Leave search or the window overview"]];

/** Small animated pictures; decoration for the text beside them. */
function Scene({ k }: { k: string }) {
  const id = "sc" + k, win = (x: number, y: number, w: number, h: number, c = "#fff", cls?: string) => <g className={cls}><rect x={x} y={y} width={w} height={h} rx="7" fill={c} filter={`url(#${id}s)`} /><rect x={x} y={y} width={w * 0.28} height={h} rx="7" fill="#dfe6f5" />{["#ff5f57", "#febc2e", "#28c840"].map((f, i) => <circle key={f} cx={x + 8 + i * 7} cy={y + 8} r="2.3" fill={f} />)}<g fill="#c9d2e6">{[22, 32, 42].map((d) => d < h - 8 && <rect key={d} x={x + w * 0.36} y={y + d} width={w * 0.5} height="4" rx="2" />)}</g></g>;
  const C = ["#4b9dff", "#ff6b6b", "#ffb93b", "#47cf73", "#a978ff", "#33c7d9", "#ff7eb6", "#8793ab"], icons = (n: number, x: number, y: number, s: number, gap: number, cols = n, cls?: string) => Array.from({ length: n }, (_, i) => <rect key={i} className={i === 2 ? cls : undefined} x={x + (i % cols) * (s + gap)} y={y + Math.floor(i / cols) * (s + gap)} width={s} height={s} rx={s * 0.26} fill={C[i % 8]} />);
  const dock = <><rect x="82" y="150" width="156" height="25" rx="8" fill="#fff" opacity=".45" />{icons(7, 89, 154, 17, 4, 7, k === "dock" ? "sc-hop" : undefined)}</>;
  const phone = (kids: ReactNode) => <><rect x="108" y="8" width="104" height="190" rx="18" fill="#10131f" /><rect x="112" y="12" width="96" height="182" rx="14.5" fill={`url(#${id}p)`} />{kids}</>;
  const sheet = (kids: ReactNode, cls?: string) => <g className={cls}><rect x="70" y="28" width="180" height="116" rx="12" fill="#fff" filter={`url(#${id}s)`} />{kids}</g>;
  const doc = (x: number, y: number, c: string, l = "", cls?: string) => <g className={cls}><path d={`M${x} ${y + 5}a5 5 0 0 1 5-5h24l13 13v39a5 5 0 0 1-5 5h-32a5 5 0 0 1-5-5z`} fill="#fff" filter={`url(#${id}s)`} /><rect x={x + 7} y={y + 24} width="28" height="20" rx="4" fill={c} />{l && <text x={x + 21} y={y + 39} textAnchor="middle" fontSize="14" fontWeight="800" fill="#fff">{l}</text>}</g>;
  const art: Record<string, ReactNode> = {
    dock: <>{win(72, 30, 176, 96)}{dock}</>, home: phone(<>{icons(12, 119, 40, 16, 6, 4)}<rect x="117" y="164" width="86" height="24" rx="9" fill="#fff" opacity=".4" />{icons(4, 122, 168, 16, 5)}</>),
    search: <>{dock}<rect x="66" y="58" width="188" height="34" rx="12" fill="#fff" filter={`url(#${id}s)`} /><circle cx="84" cy="74" r="6" fill="none" stroke="#5c6680" strokeWidth="2.6" /><path d="m88.5 78.5 5 5" stroke="#5c6680" strokeWidth="2.6" strokeLinecap="round" /><rect x="102" y="71" width="92" height="7" rx="3.5" fill="#aab5cc" className="sc-type" /></>,
    control: <>{dock}<rect x="196" y="20" width="106" height="106" rx="14" fill="#fff" opacity=".93" filter={`url(#${id}s)`} /><rect x="204" y="28" width="42" height="42" rx="10" fill="#4b9dff" /><rect x="252" y="28" width="42" height="42" rx="10" fill="#e3e8f3" /><rect x="204" y="77" width="90" height="16" rx="8" fill="#e3e8f3" /><rect x="204" y="77" width="58" height="16" rx="8" fill="#ffb93b" />{icons(5, 206, 102, 14, 4.5)}</>,
    ball: phone(<><rect x="118" y="30" width="84" height="118" rx="8" fill="#fff" opacity=".9" /><g className="sc-pop"><rect x="122" y="70" width="60" height="22" rx="7" fill="#4b9dff" /><rect x="122" y="96" width="60" height="22" rx="7" fill="#ffb93b" /></g><circle cx="196" cy="94" r="13" fill="#3a4157" opacity=".85" /><circle cx="196" cy="94" r="7" fill="#fff" className="sc-tap" /></>),
    swipe: phone(<><g className="sc-up"><rect x="112" y="12" width="96" height="182" rx="14" fill="#fff" /><g fill="#d5dcec"><rect x="122" y="34" width="60" height="7" rx="3.5" /><rect x="122" y="50" width="76" height="44" rx="6" /><rect x="122" y="102" width="70" height="5" rx="2.5" /></g></g><rect x="142" y="187" width="36" height="3" rx="1.5" fill="#1d2233" /></>),
    hold: phone(<>{icons(8, 119, 40, 16, 6, 4)}<g className="sc-pop"><rect x="122" y="92" width="76" height="52" rx="9" fill="#fff" /><g fill="#c0c9dc"><rect x="130" y="101" width="40" height="5" rx="2.5" /><rect x="130" y="115" width="34" height="5" rx="2.5" /></g><rect x="130" y="130" width="46" height="5" rx="2.5" fill="#ff5a5f" /></g></>),
    snap: <><rect x="6" y="20" width="151" height="124" rx="8" fill="#fff" opacity=".25" stroke="#fff" />{win(92, 40, 136, 88, "#fff", "sc-left")}{dock}</>, expose: <>{win(24, 30, 82, 50)}{win(119, 30, 82, 50)}{win(214, 30, 82, 50)}{win(71, 92, 82, 50)}{win(167, 92, 82, 50)}</>,
    fill: <>{win(92, 44, 136, 84, "#fff", "sc-grow")}{dock}</>, upload: <>{win(110, 40, 180, 104)}{doc(40, 60, "#4b9dff", "", "sc-drop")}</>,
    office: <>{doc(76, 62, "#2b6fd6", "W")}{doc(139, 62, "#1f9254", "X")}{doc(202, 62, "#d9532c", "P")}</>, trash: <><path d="M132 78h56l-6 70a8 8 0 0 1-8 7h-28a8 8 0 0 1-8-7z" fill="#eef2fa" filter={`url(#${id}s)`} /><rect x="126" y="70" width="68" height="9" rx="4.5" fill="#fff" />{doc(139, 26, "#ffb93b", "", "sc-back")}</>,
    store: sheet(<><rect x="84" y="42" width="44" height="44" rx="12" fill="#a978ff" /><rect x="138" y="48" width="66" height="8" rx="4" fill="#5c6680" /><rect x="138" y="64" width="46" height="6" rx="3" fill="#c0c9dc" /><rect x="84" y="108" width="152" height="8" rx="4" fill="#e3e8f3" /><rect x="84" y="108" width="152" height="8" rx="4" fill="#4b9dff" className="sc-load" /></>),
    own: <><path d="m160 40 50 24v52l-50 25-50-25V64z" fill="#ffcf8a" filter={`url(#${id}s)`} /><path d="m110 64 50 25 50-25M160 89v52" fill="none" stroke="#c9832e" strokeWidth="3" /><path d="m134 52 50 25v16" fill="none" stroke="#fff" strokeWidth="6" /></>,
    monitor: sheet(<><g stroke="#e3e8f3" strokeWidth="1.5">{[56, 80, 104, 128].map((y) => <path key={y} d={`M84 ${y}h152`} />)}</g><path d="M84 116c14-4 18-30 32-26s14 22 28 16 16-46 32-42 14 40 28 38 18-20 32-24" fill="none" stroke="#2a78d6" strokeWidth="3.5" strokeLinecap="round" pathLength={1} className="sc-draw" /></>),
    news: sheet(<><rect x="84" y="42" width="152" height="46" rx="8" fill="#4b8dff" /><g fill="#c0c9dc"><rect x="84" y="98" width="120" height="8" rx="4" fill="#5c6680" /><rect x="84" y="114" width="150" height="5" rx="2.5" /><rect x="84" y="126" width="104" height="5" rx="2.5" /></g></>),
    wall: <>{["tide", "lagoon", "aurora"].map((w, i) => <image key={w} href={`/wallpapers/${w}.jpg`} x={38 + i * 84} y={62} width="76" height="60" preserveAspectRatio="xMidYMid slice" clipPath="inset(0 round 9px)" />)}</>,
    dark: <><rect x="60" y="34" width="200" height="110" rx="12" fill="#fff" /><path d="M160 34h88a12 12 0 0 1 12 12v86a12 12 0 0 1-12 12h-88z" fill="#1d2233" /><circle cx="110" cy="89" r="16" fill="#ffb93b" /><path d="M221 100a18 18 0 1 1-13-27 14 14 0 0 0 13 27z" fill="#dfe6f5" /></>,
  };
  return <svg viewBox="0 0 320 200" className="scene" preserveAspectRatio="xMidYMid slice" aria-hidden><defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#6f8cff" /><stop offset=".55" stopColor="#8f5fe0" /><stop offset="1" stopColor="#ef7a6d" /></linearGradient><linearGradient id={id + "p"} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#33459f" /><stop offset="1" stopColor="#e08a7c" /></linearGradient><filter id={id + "s"} x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dy="4" stdDeviation="5" floodOpacity=".25" /></filter></defs><rect width="320" height="200" fill={`url(#${id})`} />{art[k]}</svg>;
}

export default function Tips() {
  const { id: win, args, mobile, compact, setTitle } = useWin(), seen = useSettings((s) => s.seen), set = useSettings((s) => s.set), all = groups(mobile);
  const [gid, setGid] = useState("start"), [n, setN] = useState(0), [detail, setDetail] = useState(!mobile), g = all.find((x) => x.id === gid) ?? all[0], keys = gid === "keys" && !mobile, tip = g.tips[Math.min(n, g.tips.length - 1)], last = n >= g.tips.length - 1, next = all[all.indexOf(g) + 1];
  const total = all.flatMap((x) => x.tips), done = total.filter((t) => seen.includes(t.id)).length;
  useEffect(() => setTitle("Tips"), [setTitle]);
  useEffect(() => { if (detail && !keys && !useSettings.getState().seen.includes(tip.id)) set({ seen: [...useSettings.getState().seen, tip.id] }); }, [detail, keys, tip.id, set]);
  const go = (id: string) => { setGid(id); setN(0); setDetail(true); };
  useEffect(() => { if (args.section) { setGid(args.section); setN(0); setDetail(true); } }, [args]);
  return (
    <AppShell className="tips" sideTitle="Tips" sideWidth={200} title={keys ? "Keyboard shortcuts" : g.name} subtitle={keys ? undefined : `${n + 1} of ${g.tips.length}`} detail={detail} onBack={() => setDetail(false)}
      sidebar={<>{all.map((x) => { const left = x.tips.filter((t) => !seen.includes(t.id)).length; return <Row key={x.id} active={!compact && !keys && g.id === x.id} onClick={() => go(x.id)} icon={<span className="chip" style={{ background: x.color }}><x.icon size={14} /></span>} end={left || <Check size={14} aria-label="All read" />}>{x.name}</Row>; })}
        {!mobile && <Row active={!compact && keys} onClick={() => go("keys")} icon={<span className="chip" style={{ background: "#4a5261" }}><Keyboard size={14} /></span>}>Keyboard shortcuts</Row>}
        <div className="side-sto"><i className="meter"><i style={{ width: (done / total.length) * 100 + "%" }} /></i><small>{done === total.length ? "You’ve read every tip" : `${done} of ${total.length} read`}</small></div></>}
      tools={keys ? undefined : <><TB label="Previous tip" disabled={n === 0} onClick={() => setN(n - 1)}><ChevronLeft size={20} /></TB><TB label="Next tip" disabled={last} onClick={() => setN(n + 1)}><ChevronRight size={20} /></TB></>}>
      {keys ? <div className="scroll set-body"><section className="grp"><div>{KEYS.map(([k, l]) => <div className="line" key={k}><span>{l}</span><span>{k.split(" ").map((x) => <kbd key={x}>{x}</kbd>)}</span></div>)}</div></section></div>
        : <div className="scroll tip-body" key={tip.id}><Scene k={tip.art} /><div className="tip-text"><h2>{tip.title}</h2><p>{tip.text}</p>
          <div>{tip.act && <Btn onClick={() => tip.act![1](win)}>{tip.act[0]}</Btn>}{(!last || next) && <Btn primary onClick={() => (last ? go(next.id) : setN(n + 1))}>{last ? `Next: ${next.name}` : "Next tip"}</Btn>}</div>
          <div className="tip-dots" aria-hidden>{g.tips.map((t, i) => <i key={t.id} className={cx(i === n && "on")} />)}</div></div></div>}
    </AppShell>
  );
}
