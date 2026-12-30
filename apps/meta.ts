import type { Kind } from "@/lib/fs";

export type AppId = "files" | "photos" | "movies" | "downloads" | "mail" | "notes" | "text" | "code" | "terminal" | "preview" | "word" | "excel" | "ppt" | "settings" | "store" | "docker" | "web" | "tips" | "monitor" | "news";
export type AppMeta = { name: string; w: number; h: number; single?: boolean; /** Opened by other apps, not listed on its own. */ hidden?: boolean; keywords?: string };

export const APPS: Record<AppId, AppMeta> = {
  files: { name: "Files", w: 920, h: 580, keywords: "finder folders storage upload" },
  photos: { name: "Photos", w: 1000, h: 660, single: true, keywords: "images pictures gallery" },
  movies: { name: "Movies", w: 980, h: 640, single: true, keywords: "video films player" },
  downloads: { name: "Downloads", w: 760, h: 520, single: true, keywords: "torrent bittorrent bt magnet transmission" },
  mail: { name: "Mail", w: 1060, h: 660, single: true, keywords: "email inbox" },
  notes: { name: "Notes", w: 860, h: 580, single: true },
  text: { name: "Text Editor", w: 680, h: 520, keywords: "txt plain" },
  code: { name: "Code", w: 1000, h: 660, keywords: "editor programming" },
  terminal: { name: "Terminal", w: 740, h: 460, keywords: "shell console command" },
  preview: { name: "Preview", w: 860, h: 700, keywords: "pdf image viewer" },
  word: { name: "Word", w: 1080, h: 740, keywords: "docx document writer" },
  excel: { name: "Excel", w: 1080, h: 700, keywords: "xlsx spreadsheet sheet" },
  ppt: { name: "PowerPoint", w: 1120, h: 740, keywords: "pptx slides presentation" },
  store: { name: "App Store", w: 1000, h: 680, single: true, keywords: "software install download apps" },
  docker: { name: "Docker", w: 980, h: 620, single: true, keywords: "containers images volumes" },
  monitor: { name: "Monitor", w: 960, h: 680, single: true, keywords: "cpu processor memory network disk load activity history performance" },
  news: { name: "News", w: 1040, h: 700, single: true, keywords: "guides hardware software buying learn" },
  tips: { name: "Tips", w: 860, h: 620, single: true, keywords: "help guide learn shortcuts" },
  web: { name: "Web App", w: 1040, h: 700, hidden: true },
  settings: { name: "Settings", w: 820, h: 600, single: true, keywords: "preferences wallpaper storage network users" },
};
export const APP_IDS = (Object.keys(APPS) as AppId[]).filter((a) => !APPS[a].hidden);

export const APP_FOR: Record<Kind, AppId | null> = {
  folder: "files", image: "preview", video: "movies", audio: null, pdf: "preview", word: "word", excel: "excel", ppt: "ppt", code: "code", text: "text", other: null,
};
