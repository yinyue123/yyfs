"use client";
import { Download, FilePlus2, FolderOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { baseName, download, readBytes, uniquePath, useFs, writeFile, type Kind } from "@/lib/fs";
import { closeHooks, pickFile, toast, useWin } from "@/lib/store";
import { AppShell, Btn, Empty, Spinner, StartScreen, TB } from "@/components/ui";

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";
export type EditorProps = {
  bytes: Uint8Array; name: string;
  onSave: (b: Uint8Array | ArrayBuffer) => void;
  onState: (s: SaveState) => void;
  /** Registers how to get the current bytes, used to save before the window closes. */
  bind: (save: () => Promise<Uint8Array | ArrayBuffer | null>) => void;
  onError: (e: Error) => void;
};
/** Everything around a document editor: start screen, loading, autosave to the file layer, save-on-close. */
export function OfficeShell({ kind, extn, app, noun, children }: { kind: Kind; extn: string; app: string; noun: string; children: (p: EditorProps) => ReactNode }) {
  const { args, setArgs, setTitle, id } = useWin(), path = args.path, nodeId = useFs((s) => (path ? s.nodes[path]?.id : undefined));
  const [doc, setDoc] = useState<{ id: string; bytes: Uint8Array } | null>(null), [err, setErr] = useState<string | null>(null), [state, setState] = useState<SaveState>("idle");
  const cur = useRef<string | undefined>(nodeId), saver = useRef<(() => Promise<Uint8Array | ArrayBuffer | null>) | null>(null), st = useRef<SaveState>("idle"), writing = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => setTitle(path ? baseName(path) : app), [path, app, setTitle]);

  const write = useCallback((file: string | undefined, b: Uint8Array | ArrayBuffer) => {
    // Resolve by id so a rename made elsewhere is respected.
    const n = Object.values(useFs.getState().nodes).find((x) => x.id === file);
    if (!n) return Promise.resolve();
    writing.current = writing.current.catch(() => {}).then(() => writeFile(n.path, b));
    return writing.current;
  }, []);
  const flush = useCallback(async () => {
    if ((st.current === "dirty" || st.current === "saving" || st.current === "error") && saver.current) { const file = cur.current, b = await saver.current(); if (b) await write(file, b); st.current = "saved"; }
    await writing.current;
  }, [write]);
  useEffect(() => { closeHooks.set(id, flush); return () => { closeHooks.delete(id); }; }, [id, flush]);
  useEffect(() => {
    let dead = false;
    cur.current = nodeId; saver.current = null; st.current = "idle"; setState("idle"); setErr(null); setDoc(null);
    if (path && nodeId) readBytes(path).then((bytes) => { if (!dead) setDoc({ id: nodeId, bytes }); }).catch((e: Error) => { if (!dead) setErr(e.message); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);
  const switchTo = async (p: string) => { try { await flush(); setArgs({ path: p }); } catch (e) { toast(`Couldn’t save the open ${noun}: ${(e as Error).message}`); } };
  const create = async () => { const r = await fetch(`/samples/docs/blank.${extn}`); if (!r.ok) return toast(`Couldn’t create a new ${noun}.`); const p = uniquePath("/Documents", `Untitled.${extn}`); await writeFile(p, await r.blob()); await switchTo(p); };
  const open = async () => { const p = await pickFile(`Open a ${noun}`, [extn]); if (p) await switchTo(p); };
  const label = { idle: "", dirty: "Edited", saving: "Saving…", saved: "Saved", error: "Couldn’t save" }[state];
  return (
    <AppShell className="office" title={path ? baseName(path) : app} subtitle={path ? label || undefined : undefined} tools={<><TB label={`New ${noun}`} onClick={() => void create()}><FilePlus2 size={18} /></TB><TB label={`Open ${noun}`} onClick={() => void open()}><FolderOpen size={18} /></TB>{path && nodeId && <TB label="Download" onClick={() => void flush().then(() => download(path)).catch((e: Error) => toast(e.message))}><Download size={18} /></TB>}</>}>
      {!path || !nodeId ? <StartScreen heading={`Open a ${noun}`} kinds={[kind]} onOpen={(p) => void switchTo(p)} onNew={() => void create()} newLabel={`Blank ${noun}`} />
        : err ? <Empty title={`This ${noun} couldn’t be opened`}><p>{err}</p><Btn onClick={() => setArgs({})}>Choose another</Btn></Empty>
        : !doc || doc.id !== nodeId ? <Spinner label={`Opening ${noun}`} />
        : <div className="office-host" key={doc.id}>{children({ bytes: doc.bytes, name: baseName(path), onSave: (b) => void write(doc.id, b).catch((e: Error) => { setState("error"); toast(e.message); }), onState: (s) => { st.current = s; setState(s); }, bind: (f) => { saver.current = f; }, onError: (e) => { console.error(e); } })}</div>}
    </AppShell>
  );
}
