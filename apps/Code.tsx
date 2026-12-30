"use client";
import { ChevronRight, FilePlus2, FileCode2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { yaml } from "@codemirror/lang-yaml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { go } from "@codemirror/legacy-modes/mode/go";
import { rust } from "@codemirror/legacy-modes/mode/rust";
import { baseName, dirName, ext, kindOf, listDir, moveListeners, uniquePath, useFs, visible, writeFile } from "@/lib/fs";
import { useDark, useWin } from "@/lib/store";
import { useTextFile } from "@/lib/useTextFile";
import { AppShell, cx, Empty, Sheet, Spinner, TB, Btn } from "@/components/ui";

const langOf = (p: string) => {
  switch (ext(p)) {
    case "js": case "jsx": case "mjs": return ["JavaScript", javascript({ jsx: true })] as const;
    case "ts": return ["TypeScript", javascript({ typescript: true })] as const;
    case "tsx": return ["TypeScript JSX", javascript({ jsx: true, typescript: true })] as const;
    case "py": return ["Python", python()] as const;
    case "html": case "xml": return ["HTML", html()] as const;
    case "css": return ["CSS", css()] as const;
    case "json": return ["JSON", json()] as const;
    case "md": return ["Markdown", markdown()] as const;
    case "yml": case "yaml": return ["YAML", yaml()] as const;
    case "sh": return ["Shell", StreamLanguage.define(shell)] as const;
    case "go": return ["Go", StreamLanguage.define(go)] as const;
    case "rs": return ["Rust", StreamLanguage.define(rust)] as const;
    default: return ["Plain text", null] as const;
  }
};
function Tree({ dir, depth, cur, onOpen }: { dir: string; depth: number; cur?: string; onOpen: (p: string) => void }) {
  const nodes = useFs((s) => s.nodes), [open, setOpen] = useState<Record<string, boolean>>({ "/Projects": true, "/Projects/weather-station": true });
  const items = listDir(nodes, dir).filter((n) => visible(n) && (n.dir || ["code", "text"].includes(kindOf(n))) && !["/Photos", "/Movies"].includes(n.path));
  return <>{items.map((n) => (
    <div key={n.id}>
      <button type="button" className={cx("tree", cur === n.path && "on")} style={{ paddingLeft: 10 + depth * 14 }} aria-expanded={n.dir ? !!open[n.path] : undefined} onClick={() => (n.dir ? setOpen((o) => ({ ...o, [n.path]: !o[n.path] })) : onOpen(n.path))}>{n.dir ? <ChevronRight size={14} className={cx(open[n.path] && "rotate-90")} /> : <FileCode2 size={14} />}<span className="truncate">{baseName(n.path)}</span></button>
      {n.dir && open[n.path] && <Tree dir={n.path} depth={depth + 1} cur={cur} onOpen={onOpen} />}
    </div>
  ))}</>;
}
export default function Code() {
  const { args, setArgs, setTitle, compact } = useWin(), path = args.path, f = useTextFile(path), dark = useDark(), nodes = useFs((s) => s.nodes);
  const [tabs, setTabs] = useState<string[]>(path ? [path] : []), [detail, setDetail] = useState(!!path), [naming, setNaming] = useState(false), [pos, setPos] = useState<[number, number]>([1, 1]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setTitle(path ? baseName(path) : "Code"); if (path) { setTabs((t) => (t.includes(path) ? t : [...t, path])); setDetail(true); } }, [path, setTitle]);
  useEffect(() => { const l = (a: string, b: string) => setTabs((t) => t.map((p) => (p === a ? b : p.startsWith(a + "/") ? b + p.slice(a.length) : p))); moveListeners.add(l); return () => { moveListeners.delete(l); }; }, []);
  const live = tabs.filter((t) => nodes[t]);
  const [lang, extn] = useMemo(() => langOf(path ?? ""), [path]);
  const extensions = useMemo(() => (extn ? [extn] : []), [extn]);
  const shut = (p: string) => { const i = live.indexOf(p), rest = live.filter((t) => t !== p); setTabs(rest); if (p === path) setArgs(rest.length ? { path: rest[Math.max(0, i - 1)] } : {}); };
  const create = async () => { const name = input.current?.value.trim(); if (!name || name.includes("/")) return; const p = uniquePath(path ? dirName(path) : "/Projects", name); await writeFile(p, ""); setNaming(false); setArgs({ path: p }); };
  return (
    <AppShell className="code-app" sideTitle="Explorer" sideWidth={215} detail={detail} onBack={() => setDetail(false)} title={path ? baseName(path) : "Code"} subtitle={path ? { saved: dirName(path), dirty: "Saving…", error: "Couldn’t save" }[f.state] : undefined}
      sideTools={<TB label="New file" onClick={() => setNaming(true)}><FilePlus2 size={17} /></TB>} sidebar={<Tree dir="/" depth={0} cur={path} onOpen={(p) => { setArgs({ path: p }); setDetail(true); }} />}>
      {live.length > 0 && !(compact && live.length < 2) && <div className="tabs" role="tablist">{live.map((t) => <div key={t} className={cx(t === path && "on")}><button type="button" role="tab" aria-selected={t === path} onClick={() => setArgs({ path: t })}>{baseName(t)}</button><button type="button" aria-label={`Close ${baseName(t)}`} onClick={() => shut(t)}><X size={12} /></button></div>)}</div>}
      {!path || !nodes[path] ? <Empty icon={<FileCode2 size={42} />} title="Pick a file to edit"><p>Choose one from the explorer, or start a new one.</p><Btn primary onClick={() => setNaming(true)}>New file</Btn></Empty> : f.text === null ? <Spinner /> : (
        <><CodeMirror key={nodes[path].id} className="cm" value={f.text} onChange={f.edit} theme={dark ? "dark" : "light"} extensions={extensions} height="100%" onUpdate={(u) => { if (u.selectionSet || u.docChanged) { const h = u.state.selection.main.head, l = u.state.doc.lineAt(h); setPos([l.number, h - l.from + 1]); } }} />
          <footer className="f-foot"><span>Line {pos[0]}, column {pos[1]}</span><span className="ml-auto">{lang}</span></footer></>
      )}
      {naming && <Sheet title="New file" onClose={() => setNaming(false)}><input ref={input} className="field" placeholder="script.py" aria-label="File name" onKeyDown={(e) => e.key === "Enter" && void create()} /><p>Saved in {path ? dirName(path) : "/Projects"}.</p><div className="sheet-acts"><Btn onClick={() => setNaming(false)}>Cancel</Btn><Btn primary onClick={() => void create()}>Create</Btn></div></Sheet>}
    </AppShell>
  );
}
