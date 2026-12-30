import { APP_FOR } from "@/apps/meta";
import { baseName, kindOf, useFs } from "./fs";
import { addTorrent, isRemote } from "./nas";
import { toast, useWM } from "./store";

export function openPath(path: string) {
  const n = useFs.getState().nodes[path];
  if (!n) return;
  const app = APP_FOR[kindOf(n)];
  if (isRemote() && /\.torrent$/i.test(path)) {
    void addTorrent(path).then(() => useWM.getState().open("downloads"), (e: Error) => toast(e.message));
    return;
  }
  if (!app) return toast(`There is no app for “${baseName(path)}” yet. You can still download it from Files.`);
  useWM.getState().open(app, { path }, app === "files");
}
