import type { ReactNode } from "react";
import { baseName, ext, kindOf, type FNode } from "@/lib/fs";
import type { AppId } from "@/apps/meta";

type IconId = AppId | "launchpad" | "trash" | "trashfull";
const T = (t: string, x = 32, y = 43, s = 32) => <text x={x} y={y} fontSize={s} fontWeight="800" textAnchor="middle" fill="#fff" fontFamily="ui-rounded, -apple-system, Inter, Arial, sans-serif">{t}</text>;

const ART: Record<IconId, { bg: [string, string]; art: ReactNode }> = {
  files: { bg: ["#5cc3ff", "#1273ea"], art: <><path d="M11 21a4 4 0 0 1 4-4h11l5 5h18a4 4 0 0 1 4 4v20a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4z" fill="#0b57c4" /><path d="M11 28a3 3 0 0 1 3-3h36a3 3 0 0 1 3 3v18a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4z" fill="#fff" /><circle cx="19" cy="43" r="2.4" fill="#34c759" /><path d="M26 43h20" stroke="#b9cbe2" strokeWidth="3" strokeLinecap="round" /></> },
  photos: { bg: ["#ffffff", "#eceef3"], art: <><circle cx="43" cy="21" r="7" fill="#ffb01f" /><path d="M8 49 24 27a3 3 0 0 1 5 0l16 22z" fill="#2fb8a6" /><path d="m27 49 12-15a3 3 0 0 1 4.6 0L56 49z" fill="#3d7bf5" /><path d="M8 48h48v2a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4z" fill="#e94f86" /></> },
  movies: { bg: ["#9a5cff", "#4a1fb8"], art: <><rect x="11" y="26" width="42" height="26" rx="4" fill="#fff" /><path d="m11.5 24 39.5-10 1.6 6.4-39.5 10z" fill="#fff" /><path d="m18 22.5 5 4.400m5-7 5 4.500m5-7 5 4.5" stroke="#5a2bd0" strokeWidth="4" /><path d="M28 33.500v11l10-5.5z" fill="#5a2bd0" /></> },
  mail: { bg: ["#57d0ff", "#1766f0"], art: <><rect x="10" y="17" width="44" height="31" rx="5" fill="#fff" /><path d="m12 20 17 15a4.5 4.5 0 0 0 6 0l17-15M12 46l14-13m26 13L38 33" fill="none" stroke="#5aa5f7" strokeWidth="2.6" /></> },
  notes: { bg: ["#ffffff", "#f4f2ea"], art: <><path d="M0 0h64v18H0z" fill="#ffcc2e" /><path d="M0 18h64" stroke="#d9a400" strokeWidth="1.5" strokeDasharray="2 2.5" /><path d="M12 30h40M12 39h40M12 48h26" stroke="#c6c2b4" strokeWidth="2.6" strokeLinecap="round" /></> },
  text: { bg: ["#f7f8fa", "#d9dde4"], art: <><rect x="14" y="10" width="33" height="44" rx="3" fill="#fff" stroke="#c4cad4" /><path d="M20 19h21M20 26h21M20 33h15M20 40h10" stroke="#9aa3b2" strokeWidth="2.2" strokeLinecap="round" /><path d="m32 48 1.5-6L50 25.5l4.5 4.500L38 46.500z" fill="#ffb01f" /><path d="m32 48 1.5-6 4.5 4.500z" fill="#31353d" /><path d="m50 25.5 4.5 4.5 2-2a2 2 0 0 0 0-3L55 23.500a2 2 0 0 0-3 0z" fill="#ee6a7c" /></> },
  code: { bg: ["#3b4a78", "#141a33"], art: <><path d="m23 21-11 11 11 11M41 21l11 11-11 11" fill="none" stroke="#7fe3ff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" /><path d="m36 16-8 32" stroke="#ff8fb8" strokeWidth="4.5" strokeLinecap="round" /></> },
  terminal: { bg: ["#4b4f58", "#17181c"], art: <><rect x="6" y="6" width="52" height="52" rx="9" fill="#0c0d10" /><path d="m15 20 9 8-9 8" fill="none" stroke="#5ff08c" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" /><path d="M29 38h13" stroke="#fff" strokeWidth="4.2" strokeLinecap="round" /></> },
  preview: { bg: ["#ff8a73", "#d92b3a"], art: <><path d="M16 10h22l10 10v31a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3V13a3 3 0 0 1 3-3z" fill="#fff" /><path d="M38 10v7a3 3 0 0 0 3 3h7z" fill="#ffc9c2" /><path d="M20 27h19M20 33h12" stroke="#dcc3c3" strokeWidth="2.6" strokeLinecap="round" /><circle cx="39" cy="40" r="8.5" fill="#bfe4ff" stroke="#3a3f4a" strokeWidth="3.2" /><path d="m45.5 46.5 7 7" stroke="#3a3f4a" strokeWidth="5" strokeLinecap="round" /></> },
  word: { bg: ["#4c9bff", "#1549b0"], art: <><rect x="29" y="12" width="25" height="40" rx="3" fill="#fff" opacity=".92" /><path d="M41 21h8M41 28h8M41 35h8M41 42h8" stroke="#7aa7ea" strokeWidth="2.4" strokeLinecap="round" /><rect x="9" y="18" width="28" height="28" rx="5" fill="#0d3a94" />{T("W", 23, 39.5, 20)}</> },
  excel: { bg: ["#3ed58c", "#0b7a45"], art: <><rect x="25" y="12" width="29" height="40" rx="3" fill="#fff" opacity=".94" /><path d="M25 22h29M25 32h29M25 42h29M45 12v40" stroke="#7fcfa6" strokeWidth="1.8" /><rect x="9" y="18" width="28" height="28" rx="5" fill="#075c33" />{T("X", 23, 39.5, 20)}</> },
  ppt: { bg: ["#ff9a5c", "#d2401c"], art: <><circle cx="37" cy="32" r="19" fill="#fff" opacity=".94" /><path d="M39 30V13a19 19 0 0 1 17 17z" fill="#ffb48c" /><rect x="9" y="18" width="28" height="28" rx="5" fill="#a92f10" />{T("P", 23, 39.5, 20)}</> },
  settings: { bg: ["#a9b0bb", "#5a616d"], art: <><g fill="#fff">{[0, 45, 90, 135].map((a) => <rect key={a} x="27" y="9" width="10" height="46" rx="3" transform={`rotate(${a} 32 32)`} />)}<circle cx="32" cy="32" r="17" /></g><circle cx="32" cy="32" r="10.5" fill="#69707d" /><circle cx="32" cy="32" r="4.5" fill="#fff" /></> },
  store: { bg: ["#4fc1ff", "#1a62f0"], art: <><path d="M19 24h26l3 25a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4z" fill="#fff" /><path d="M24 28v-6a8 8 0 0 1 16 0v6" fill="none" stroke="#fff" strokeWidth="3.6" strokeLinecap="round" /><path d="M24 28v-4m16 4v-4" stroke="#2f7cf3" strokeWidth="3.6" strokeLinecap="round" /><path d="M32 32v12m-5.5-5 5.5 5.5 5.5-5.5" fill="none" stroke="#2f7cf3" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" /></> },
  docker: { bg: ["#3fb6e8", "#0d5a9c"], art: <><g fill="#fff">{[[14, 30], [24, 30], [34, 30], [24, 20], [34, 20], [34, 10]].map(([x, y]) => <rect key={x + "" + y} x={x} y={y} width="8.4" height="8.4" rx="1.8" />)}</g><path d="M8 42h48c-2 8-9 13-20 13H26C15 55 10 50 8 42z" fill="#bfe6fa" /></> },
  downloads: { bg: ["#4ade9b", "#0a8f63"], art: <><path d="M32 12v24M21 27l11 11 11-11" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /><path d="M13 41v5a6 6 0 0 0 6 6h26a6 6 0 0 0 6-6v-5" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" opacity=".85" /></> },
  monitor: { bg: ["#3b4256", "#12151f"], art: <><path d="M12 22h40M12 34h40M12 46h40" stroke="#fff" strokeOpacity=".16" strokeWidth="1.6" /><path d="M10 38h10l5-16 8 28 6-19 4 7h11" fill="none" stroke="#4be38a" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /></> },
  news: { bg: ["#ff7a6b", "#d42a45"], art: <><path d="M48 24h5a2 2 0 0 1 2 2v20a6 6 0 0 1-6 6h-6z" fill="#ffd0cb" /><rect x="11" y="13" width="37" height="39" rx="5" fill="#fff" /><path d="M49 52H17a6 6 0 0 1-6-6" fill="#fff" /><rect x="17" y="20" width="12" height="12" rx="2" fill="#e8455a" /><path d="M34 22h8M34 29h8M18 38h24M18 45h17" stroke="#8b93a7" strokeWidth="3" strokeLinecap="round" /></> },
  tips: { bg: ["#ffdc4a", "#f7a51b"], art: <><path d="M32 11a16 16 0 0 0-9 29c2 1.5 2.5 3.5 2.5 6h13c0-2.5.5-4.5 2.5-6a16 16 0 0 0-9-29z" fill="#fff" /><path d="M27 51h10M29 56h6" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" /><path d="M27.5 31l4.5 4 4.5-4M32 35v10" fill="none" stroke="#f0a020" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></> },
  web: { bg: ["#8e97a6", "#4a5261"], art: <circle cx="32" cy="32" r="16" fill="none" stroke="#fff" strokeWidth="4" /> },
  launchpad: { bg: ["#e8ebf1", "#aab2c0"], art: <>{["#ff5f57", "#ffb01f", "#34c759", "#3d7bf5", "#a550d8", "#ee4c93", "#2fb8a6", "#7b8494", "#ff8a4c"].map((c, i) => <rect key={c} x={13 + (i % 3) * 14} y={13 + Math.floor(i / 3) * 14} width="10" height="10" rx="3" fill={c} />)}</> },
  trash: { bg: ["#f4f6f9", "#c3cad5"], art: <Bin /> },
  trashfull: { bg: ["#f4f6f9", "#c3cad5"], art: <><path d="m20 20 5-8 7 4 6-6 6 9z" fill="#fff" stroke="#a5adba" strokeLinejoin="round" /><Bin /></> },
};
function Bin() { return <><path d="M17 21h30l-3 30a4 4 0 0 1-4 3.500H24a4 4 0 0 1-4-3.500z" fill="#8e97a6" /><path d="M26 28l1 19M32 28v19M38 28l-1 19" stroke="#dde2ea" strokeWidth="2.4" strokeLinecap="round" /><rect x="13" y="17" width="38" height="5" rx="2.5" fill="#6d7686" /></>; }

export function AppIcon({ id, size = "100%" }: { id: IconId; size?: number | string }) {
  const { bg, art } = ART[id];
  return (
    <span className="app-icon" style={{ width: size, height: size, background: `linear-gradient(180deg, ${bg[0]}, ${bg[1]})` }} aria-hidden>
      <svg viewBox="0 0 64 64" width="100%" height="100%">{art}</svg>
    </span>
  );
}

const TINT: Record<string, string> = { pdf: "#e5484d", word: "#1f62d6", excel: "#168a52", ppt: "#dd5426", code: "#5361a8", text: "#7b8494", video: "#7b3ff0", audio: "#ee4c93", other: "#9aa3b2", image: "#2fb8a6" };
/** Document and folder icons; images show their own thumbnail when they have one. */
export function FileIcon({ node, size = 64, thumb }: { node: Pick<FNode, "path" | "dir" | "src">; size?: number; thumb?: string }) {
  const k = kindOf(node);
  if (k === "folder")
    return (
      <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
        <path d="M5 16a4 4 0 0 1 4-4h14.500a4 4 0 0 1 2.8 1.200L30 17h25a4 4 0 0 1 4 4v28H5z" fill="#3f9be8" />
        <path d="M5 25a4 4 0 0 1 4-4h46a4 4 0 0 1 4 4v24a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" fill="#72c1f8" />
        <path d="M5 25a4 4 0 0 1 4-4h46a4 4 0 0 1 4 4v1.500H5z" fill="#94d2fb" />
      </svg>
    );
  if (k === "image" && (thumb || node.src))
    // eslint-disable-next-line @next/next/no-img-element
    return <span className="thumb" style={{ width: size, height: size }}><img src={thumb || node.src} alt="" draggable={false} loading="lazy" /></span>;
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
      <path d="M15 5h23l13 13v37a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4z" fill="#fff" stroke="#ccd2db" />
      <path d="M38 5v9a4 4 0 0 0 4 4h9z" fill="#e3e7ed" />
      <path d="M19 25h24M19 31h24M19 37h15" stroke="#dde1e8" strokeWidth="2.2" strokeLinecap="round" />
      <rect x="7" y="42" width={Math.max(24, 11 + ext(baseName(node.path)).length * 7)} height="13" rx="3.5" fill={TINT[k]} />
      <text x={7 + Math.max(24, 11 + ext(node.path).length * 7) / 2} y="52" fontSize="9" fontWeight="700" textAnchor="middle" fill="#fff" fontFamily="-apple-system, Inter, Arial, sans-serif">{ext(node.path).toUpperCase() || "FILE"}</text>
    </svg>
  );
}
