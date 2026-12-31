"use client";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Bold, Heading2, Italic, List, ListChecks, Pin, Quote, SquarePen, Strikethrough, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { listDir, readText, trash, useFs, type FNode } from "@/lib/fs";
import { addNote, moveOld, NOTES, plain, toHtml, toText } from "@/lib/notes";
import { showMenu, toast, useWin } from "@/lib/store";
import { useTextFile } from "@/lib/useTextFile";
import { AppShell, Btn, cx, Empty, SearchField, Spinner, TB, useLongPress } from "@/components/ui";

/** Shown in the demo; older versions put them in every browser. */
const seed: { id: string; html: string; at: number; pin?: boolean }[] = [
  { id: "n1", pin: true, at: new Date(2026, 11, 28, 18).getTime(), html: '<h2>NAS to-do</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Choose drives</p></li><li data-type="taskItem" data-checked="true"><p>Set up shared folders</p></li><li data-type="taskItem" data-checked="false"><p>Copy photos from the old laptop</p></li><li data-type="taskItem" data-checked="false"><p>Test a restore from backup</p></li></ul>' },
  { id: "n2", at: new Date(2026, 11, 26, 9).getTime(), html: "<h2>Lentil soup</h2><p>Serves four, about 35 minutes.</p><ul><li><p>250 g red lentils</p></li><li><p>One onion, two carrots</p></li><li><p>1 litre stock</p></li><li><p>Cumin, lemon, olive oil</p></li></ul><p>Finish with lemon juice off the heat.</p>" },
  { id: "n3", at: new Date(2026, 11, 19, 20).getTime(), html: "<h2>Books to read</h2><p>Ask Sam for the title of the one about lighthouses.</p>" },
];
const pins = () => { try { return JSON.parse(localStorage.getItem("yyfs-notes-pins") ?? "[]") as string[]; } catch { return []; } };

function Page({ node, compact }: { node: FNode; compact: boolean }) {
  const f = useTextFile(node.path);
  return f.text === null ? <Spinner label="Opening note" /> : <Editor node={node} compact={compact} text={f.text} edit={f.edit} />;
}
function Editor({ node, compact, text, edit }: { node: FNode; compact: boolean; text: string; edit: (t: string) => void }) {
  const mine = useRef(text);
  const ed = useEditor({ immediatelyRender: false, extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true })], content: toHtml(text), editorProps: { attributes: { "aria-label": "Note", class: "note-body" } },
    onUpdate: ({ editor }) => { mine.current = toText(editor.getHTML()); edit(mine.current); } }, []);
  // Changed on the phone or elsewhere meanwhile.
  useEffect(() => { if (ed && text !== mine.current) { mine.current = text; ed.commands.setContent(toHtml(text), { emitUpdate: false }); } }, [ed, text]);
  const on = useEditorState({ editor: ed, selector: ({ editor: e }) => ({ h: !!e?.isActive("heading"), b: !!e?.isActive("bold"), i: !!e?.isActive("italic"), s: !!e?.isActive("strike"), u: !!e?.isActive("bulletList"), t: !!e?.isActive("taskList"), q: !!e?.isActive("blockquote") }) });
  useEffect(() => { if (ed && !compact && !text) ed.commands.focus(); }, [ed, compact]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ed) return null;
  const c = () => ed.chain().focus();
  const B: [string, boolean | undefined, () => void, React.ReactNode][] = [["Heading", on?.h, () => c().toggleHeading({ level: 2 }).run(), <Heading2 key="h" size={18} />], ["Bold", on?.b, () => c().toggleBold().run(), <Bold key="b" size={17} />], ["Italic", on?.i, () => c().toggleItalic().run(), <Italic key="i" size={17} />], ["Strikethrough", on?.s, () => c().toggleStrike().run(), <Strikethrough key="s" size={17} />], ["Bulleted list", on?.u, () => c().toggleBulletList().run(), <List key="u" size={18} />], ["Checklist", on?.t, () => c().toggleTaskList().run(), <ListChecks key="t" size={18} />], ["Quote", on?.q, () => c().toggleBlockquote().run(), <Quote key="q" size={16} />]];
  return <><div className="scroll" onClick={(e) => e.target === e.currentTarget && ed.commands.focus("end")}><p className="note-date">{new Date(node.mtime).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })}</p><EditorContent editor={ed} /></div><div className="note-tools" role="toolbar" aria-label="Formatting">{B.map(([l, a, f, i]) => <TB key={l} label={l} active={!!a} onMouseDown={(e) => e.preventDefault()} onClick={f}>{i}</TB>)}</div></>;
}
function Item({ n, text, pin, on, go, menu }: { n: FNode; text?: string; pin: boolean; on: boolean; go: () => void; menu: (e: { clientX: number; clientY: number }) => void }) {
  const [t, ...r] = plain(text ?? ""), press = useLongPress(menu);
  return <button type="button" className={cx("li", on && "on")} onClick={go} onContextMenu={(e) => { e.preventDefault(); menu(e); }} {...press}><b className="truncate">{pin && <Pin size={12} fill="currentColor" />}{t ?? (text === undefined ? "…" : "New note")}</b><small className="truncate"><time>{new Date(n.mtime).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time> {r[0] ?? "No more text"}</small></button>;
}
export default function Notes() {
  const { compact, setTitle } = useWin(), nodes = useFs((s) => s.nodes), [pinned, setPinned] = useState(pins), [cur, setCur] = useState<string | null>(null), [detail, setDetail] = useState(false), [q, setQ] = useState("");
  const [texts, setTexts] = useState<Record<string, { mtime: number; text: string }>>({}), asked = useRef(new Map<string, number>());
  useEffect(() => setTitle("Notes"), [setTitle]);
  useEffect(() => { moveOld(seed).catch((e: Error) => toast(`Some notes in this browser are not on the NAS yet (${e.message})`)); }, []);
  const all = useMemo(() => listDir(nodes, NOTES).filter((n) => !n.dir && /\.(md|txt)$/i.test(n.path)), [nodes]);
  useEffect(() => {
    for (const n of all) {
      if (asked.current.get(n.path) === n.mtime) continue;
      asked.current.set(n.path, n.mtime);
      readText(n.path).then((text) => setTexts((t) => ({ ...t, [n.path]: { mtime: n.mtime, text } })), () => asked.current.delete(n.path));
    }
  }, [all]);
  const isPin = (p: string) => pinned.includes(p), pin = (p: string) => { const l = isPin(p) ? pinned.filter((x) => x !== p) : [...pinned, p]; setPinned(l); localStorage.setItem("yyfs-notes-pins", JSON.stringify(l)); };
  const list = all.filter((n) => !q || (texts[n.path]?.text ?? "").toLowerCase().includes(q.toLowerCase())).sort((a, b) => Number(isPin(b.path)) - Number(isPin(a.path)) || b.mtime - a.mtime);
  const note = all.find((n) => n.path === cur) ?? (compact ? undefined : list[0]);
  useEffect(() => { if (!compact && !cur && note) setCur(note.path); }, [compact, cur, note]);
  const add = () => void addNote().then((p) => { setCur(p); setDetail(true); setQ(""); }, (e: Error) => toast(e.message));
  const rm = (n: FNode) => { const e = trash(n.path); if (e) return toast(e); if (note?.path === n.path) { setCur(list.find((x) => x.path !== n.path)?.path ?? null); setDetail(false); } toast("Note moved to the Trash"); };
  return (
    <AppShell className="notes" sideTitle="Notes" sideWidth={250} title="" detail={detail && !!note} onBack={() => setDetail(false)} sideTools={<TB label="New note" onClick={add}><SquarePen size={18} /></TB>}
      sidebar={<><div className="pb-2"><SearchField value={q} onChange={setQ} /></div>{list.map((n) => <Item key={n.path} n={n} text={texts[n.path]?.text} pin={isPin(n.path)} on={!compact && n.path === note?.path} go={() => { setCur(n.path); setDetail(true); }} menu={(e) => showMenu(e, [{ label: isPin(n.path) ? "Unpin" : "Pin to top", onClick: () => pin(n.path) }, { label: "Delete note", danger: true, onClick: () => rm(n) }])} />)}{!list.length && <p className="muted p-4">{q ? "No notes found." : "No notes yet."}</p>}</>}
      tools={note && <><TB label={isPin(note.path) ? "Unpin" : "Pin to top"} active={isPin(note.path)} onClick={() => pin(note.path)}><Pin size={17} /></TB><TB label="Delete note" onClick={() => rm(note)}><Trash2 size={17} /></TB></>}>
      {note ? <Page key={note.id} node={note} compact={compact} /> : <Empty title="No note selected"><Btn primary onClick={add}>New note</Btn></Empty>}
    </AppShell>
  );
}
