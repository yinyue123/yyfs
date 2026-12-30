"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { readText, useFs, writeFile } from "./fs";
import { closeHooks, toast, useWin } from "./store";

/** Loads a text file and saves edits shortly after typing stops, and always before closing. */
export function useTextFile(path?: string) {
  const { id } = useWin();
  const nodeId = useFs((s) => (path ? s.nodes[path]?.id : undefined));
  const mtime = useFs((s) => (path ? s.nodes[path]?.mtime : undefined));
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<"saved" | "dirty" | "error">("saved");
  const buf = useRef<string | null>(null), dirty = useRef(false), cur = useRef(path);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  cur.current = path;

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (!dirty.current || !cur.current || buf.current === null) return;
    dirty.current = false;
    try { await writeFile(cur.current, buf.current); setState("saved"); }
    catch (e) { dirty.current = true; setState("error"); throw e; }
  }, []);
  // Keyed on the file's id: a rename keeps the open buffer, a different file loads fresh.
  useEffect(() => {
    let dead = false;
    setText(null); buf.current = null; dirty.current = false; setState("saved");
    if (cur.current && nodeId) readText(cur.current).then((t) => { if (!dead) { buf.current = t; setText(t); } }).catch((e: Error) => toast(e.message));
    return () => {
      dead = true; clearTimeout(timer.current);
      const node = Object.values(useFs.getState().nodes).find((n) => n.id === nodeId);
      if (dirty.current && node && buf.current !== null) void writeFile(node.path, buf.current);
    };
  }, [nodeId]);
  // Pick up changes made by another window or the terminal, unless there are unsaved edits here.
  useEffect(() => {
    if (!cur.current || !mtime || buf.current === null || dirty.current) return;
    void readText(cur.current).then((t) => { if (!dirty.current && buf.current !== null && t !== buf.current) { buf.current = t; setText(t); } }).catch(() => {});
  }, [mtime]);
  useEffect(() => { closeHooks.set(id, flush); return () => { closeHooks.delete(id); }; }, [id, flush]);
  const edit = useCallback((t: string) => {
    if (t === buf.current) return;
    buf.current = t; dirty.current = true; setText(t); setState("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().catch(() => {}), 900);
  }, [flush]);
  return { text, edit, flush, state };
}
