"use client";
import { AArrowDown, AArrowUp, FilePlus2, FolderOpen, WrapText } from "lucide-react";
import { useEffect, useState } from "react";
import { baseName, uniquePath, writeFile } from "@/lib/fs";
import { pickFile, useWin } from "@/lib/store";
import { useTextFile } from "@/lib/useTextFile";
import { AppShell, cx, Spinner, StartScreen, TB } from "@/components/ui";

export default function TextEditor() {
  const { args, setArgs, setTitle, compact } = useWin(), path = args.path, f = useTextFile(path);
  const [size, setSize] = useState(15), [wrap, setWrap] = useState(true);
  useEffect(() => setTitle(path ? baseName(path) : "Text Editor"), [path, setTitle]);
  const create = async () => { const p = uniquePath("/Documents", "Untitled.txt"); await writeFile(p, ""); setArgs({ path: p }); };
  const open = async () => { const p = await pickFile("Open a text file", "txt md log csv json yml yaml js ts tsx py html css sh".split(" ")); if (p) setArgs({ path: p }); };
  const words = f.text?.trim() ? f.text.trim().split(/\s+/).length : 0;
  return (
    <AppShell title={path ? baseName(path) : "Text Editor"} subtitle={path ? { saved: "Saved", dirty: "Saving…", error: "Couldn’t save" }[f.state] : undefined}
      tools={<><TB label="New file" onClick={() => void create()}><FilePlus2 size={18} /></TB><TB label="Open file" onClick={() => void open()}><FolderOpen size={18} /></TB>{path && !compact && <><TB label="Smaller text" onClick={() => setSize(Math.max(10, size - 1))}><AArrowDown size={19} /></TB><TB label="Larger text" onClick={() => setSize(Math.min(32, size + 1))}><AArrowUp size={19} /></TB><TB label="Wrap lines" active={wrap} onClick={() => setWrap(!wrap)}><WrapText size={18} /></TB></>}</>}>
      {!path ? <StartScreen heading="Open a text file" kinds={["text"]} onOpen={(p) => setArgs({ path: p })} onNew={() => void create()} newLabel="New file" /> : f.text === null ? <Spinner /> : (
        <><textarea className={cx("plain", !wrap && "nowrap")} style={{ fontSize: Math.max(size, compact ? 16 : 0) }} value={f.text} onChange={(e) => f.edit(e.target.value)} aria-label={`Contents of ${baseName(path)}`} placeholder="Start typing" spellCheck={false} />
          <footer className="f-foot">{words} {words === 1 ? "word" : "words"}, {f.text.length} characters</footer></>
      )}
    </AppShell>
  );
}
