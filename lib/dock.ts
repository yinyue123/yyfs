import { APP_IDS, APPS, type AppId } from "@/apps/meta";
import { useEngine, type Software } from "./engine";
import { useCanUse } from "./nas";
import { DOCK_DEFAULT, TRAY_DEFAULT, useSettings, viewport, type MenuItem, type Win } from "./store";

/** Dock entries are built-in app ids, or "app:" and the id of installed software. */
export const TRAY_MAX = 4;
export const FIXED = ["files", "launchpad"];
export const winKey = (w: Win) => (w.app === "web" ? w.args.path ?? "web" : w.app);
export const softOf = (id: string, software: Software[]) => software.find((s) => "app:" + s.id === id);
export const nameOf = (id: string, software: Software[]) => softOf(id, software)?.name ?? APPS[id as AppId]?.name ?? "";
export const exists = (id: string, software: Software[]) => APP_IDS.includes(id as AppId) || !!softOf(id, software);

type Place = "dock" | "tray";
/** The desktop Dock and the phone's bottom row are chosen separately. */
export const place = (): Place => (viewport().mobile ? "tray" : "dock");
export function usePinned(p: Place) {
  const ids = useSettings((s) => s[p]), software = useEngine((s) => s.software), can = useCanUse();
  return ids.filter((id) => can(id) && exists(id, software) && !(p === "dock" && FIXED.includes(id)));
}
export const setPinned = (p: Place, ids: string[]) => useSettings.getState().set({ [p]: ids });
export const resetPinned = (p: Place) => setPinned(p, p === "dock" ? DOCK_DEFAULT : TRAY_DEFAULT);
export function pin(p: Place, id: string, on: boolean) {
  const ids = useSettings.getState()[p].filter((x) => x !== id && exists(x, useEngine.getState().software));
  if (!on || p === "dock" || ids.length < TRAY_MAX) setPinned(p, on ? [...ids, id] : ids);
}
export function pinItem(id: string): MenuItem {
  const p = place(), software = useEngine.getState().software, ids = useSettings.getState()[p].filter((x) => exists(x, software)), on = ids.includes(id);
  if (p === "dock" && FIXED.includes(id)) return { label: "Always in the Dock", disabled: true };
  if (on) return { label: "Remove from Dock", onClick: () => pin(p, id, false) };
  return p === "tray" && ids.length >= TRAY_MAX ? { label: "Dock is full, remove one first", disabled: true } : { label: p === "dock" ? "Keep in Dock" : "Add to Dock", onClick: () => pin(p, id, true) };
}
