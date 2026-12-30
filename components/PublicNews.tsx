"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";
import { useApplyTheme, useSettings, useViewport, WinCtx } from "@/lib/store";
import { cx } from "./ui";

const News = dynamic(() => import("@/apps/News"), { ssr: false });
const nothing = () => {};
export default function PublicNews() {
  const v = useViewport(), setup = useSettings((s) => s.setup), wallpaper = useSettings((s) => s.wallpaper);
  useApplyTheme();
  const win = useMemo(() => ({ id: "public", args: { section: typeof window === "undefined" ? "" : location.hash.slice(1) }, mobile: v.mobile, compact: v.w < 760, setTitle: nothing, close: nothing, setArgs: nothing }), [v.mobile, v.w]);
  const visit = useMemo(() => ({ label: setup === "new" ? "Set up server" : "Open desktop", go: () => location.assign("/") }), [setup]);
  return <div className={cx("public", v.mobile && "phone")} style={{ backgroundImage: `url(/wallpapers/${wallpaper}.jpg)` }}><WinCtx.Provider value={win}><News open={visit} /></WinCtx.Provider></div>;
}
