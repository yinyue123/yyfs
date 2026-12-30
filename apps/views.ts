import { lazy, type ComponentType } from "react";
import type { AppId } from "./meta";

export const VIEWS: Record<AppId, ComponentType> = {
  files: lazy(() => import("./Files")),
  photos: lazy(() => import("./Photos")),
  movies: lazy(() => import("./Movies")),
  downloads: lazy(() => import("./Downloads")),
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
  monitor: lazy(() => import("./Monitor")),
  news: lazy(() => import("./News")),
  tips: lazy(() => import("./Tips")),
  web: lazy(() => import("./WebApp")),
  settings: lazy(() => import("./Settings")),
};
