import { lazy, type ComponentType } from "react";
import type { AppId } from "./meta";

export const VIEWS: Record<AppId, ComponentType> = {
  files: lazy(() => import("./Files")),
  photos: lazy(() => import("./Photos")),
  movies: lazy(() => import("./Movies")),
  mail: lazy(() => import("./Mail")),
  notes: lazy(() => import("./Notes")),
  text: lazy(() => import("./TextEditor")),
  code: lazy(() => import("./Code")),
  terminal: lazy(() => import("./Terminal")),
  preview: lazy(() => import("./Preview")),
  word: lazy(() => import("./office/Word")),
  excel: lazy(() => import("./office/Excel")),
  ppt: lazy(() => import("./office/PowerPoint")),
  store: lazy(() => import("./Store")),
  docker: lazy(() => import("./Docker")),
  web: lazy(() => import("./WebApp")),
  settings: lazy(() => import("./Settings")),
};
