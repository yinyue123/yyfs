"use client";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Bold, Heading2, Italic, List, ListChecks, Pin, Quote, SquarePen, Strikethrough, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { showMenu, toast, useWin } from "@/lib/store";
import { AppShell, Btn, cx, Empty, SearchField, TB, useLongPress } from "@/components/ui";

type Note = { id: string; html: string; at: number; pin?: boolean };
const seed: Note[] = [
  { id: "n1", pin: true, at: new Date(2026, 11, 28, 18).getTime(), html: '<h2>NAS to-do</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Choose drives</p></li><li data-type="taskItem" data-checked="true"><p>Set up shared folders</p></li><li data-type="taskItem" data-checked="false"><p>Copy photos from the old laptop</p></li><li data-type="taskItem" data-checked="false"><p>Test a restore from backup</p></li></ul>' },
  { id: "n2", at: new Date(2026, 11, 26, 9).getTime(), html: "<h2>Lentil soup</h2><p>Serves four, about 35 minutes.</p><ul><li><p>250 g red lentils</p></li><li><p>One onion, two carrots</p></li><li><p>1 litre stock</p></li><li><p>Cumin, lemon, olive oil</p></li></ul><p>Finish with lemon juice off the heat.</p>" },
  { id: "n3", at: new Date(2026, 11, 19, 20).getTime(), html: "<h2>Books to read</h2><p>Ask Sam for the title of the one about lighthouses.</p>" },
];
const useNotes = create<{ notes: Note[]; put: (n: Note) => void; del: (id: string) => void }>()(persist((set) => ({ notes: seed, put: (n) => set((s) => ({ notes: s.notes.some((x) => x.id === n.id) ? s.notes.map((x) => (x.id === n.id ? n : x)) : [n, ...s.notes] })), del: (id) => set((s) => ({ notes: s.notes.filter((n) => n.id !== id) })) }), { name: "yyfs-notes" }));
const lines = (h: string) => { const d = new DOMParser().parseFromString(h.replace(/<\/(p|h\d|li)>/g, "$&\n"), "text/html"); return (d.body.textContent ?? "").split("\n").map((s) => s.trim()).filter(Boolean); };

function Editor({ note, compact }: { note: Note; compact: boolean }) {
  const put = useNotes((s) => s.put);
  const ed = useEditor({ immediatelyRender: false, extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true })], content: note.html, editorProps: { attributes: { "aria-label": "Note", class: "note-body" } },
    onUpdate: ({ editor }) => { const cur = useNotes.getState().notes.find((n) => n.id === note.id); if (cur) put({ ...cur, html: editor.getHTML(), at: Date.now() }); } }, [note.id]);
  const on = useEditorState({ editor: ed, selector: ({ editor: e }) => ({ h: !!e?.isActive("heading"), b: !!e?.isActive("bold"), i: !!e?.isActive("italic"), s: !!e?.isActive("strike"), u: !!e?.isActive("bulletList"), t: !!e?.isActive("taskList"), q: !!e?.isActive("blockquote") }) });
  useEffect(() => { if (ed && !compact && !note.html.replace(/<[^>]+>/g, "")) ed.commands.focus(); }, [ed, compact, note.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ed) return null;
  const c = () => ed.chain().focus();
  const B: [string, boolean | undefined, () => void, React.ReactNode][] = [["Heading", on?.h, () => c().toggleHeading({ level: 2 }).run(), <Heading2 key="h" size={18} />], ["Bold", on?.b, () => c().toggleBold().run(), <Bold key="b" size={17} />], ["Italic", on?.i, () => c().toggleItalic().run(), <Italic key="i" size={17} />], ["Strikethrough", on?.s, () => c().toggleStrike().run(), <Strikethrough key="s" size={17} />], ["Bulleted list", on?.u, () => c().toggleBulletList().run(), <List key="u" size={18} />], ["Checklist", on?.t, () => c().toggleTaskList().run(), <ListChecks key="t" size={18} />], ["Quote", on?.q, () => c().toggleBlockquote().run(), <Quote key="q" size={16} />]];
  return <><div className="scroll" onClick={(e) => e.target === e.currentTarget && ed.commands.focus("end")}><p className="note-date">{new Date(note.at).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })}</p><EditorContent editor={ed} /></div><div className="note-tools" role="toolbar" aria-label="Formatting">{B.map(([l, a, f, i]) => <TB key={l} label={l} active={!!a} onMouseDown={(e) => e.preventDefault()} onClick={f}>{i}</TB>)}</div></>;
}
function Item({ n, on, go, menu }: { n: Note; on: boolean; go: () => void; menu: (e: { clientX: number; clientY: number }) => void }) {
  const [t, ...r] = lines(n.html), press = useLongPress(menu);
  return <button type="button" className={cx("li", on && "on")} onClick={go} onContextMenu={(e) => { e.preventDefault(); menu(e); }} {...press}><b className="truncate">{n.pin && <Pin size={12} fill="currentColor" />}{t ?? "New note"}</b><small className="truncate"><time>{new Date(n.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time> {r[0] ?? "No more text"}</small></button>;
}
export default function Notes() {
  const { compact, setTitle } = useWin(), { notes, put, del } = useNotes(), [cur, setCur] = useState<string | null>(notes.find((n) => n.pin)?.id ?? notes[0]?.id ?? null), [detail, setDetail] = useState(false), [q, setQ] = useState("");
  useEffect(() => setTitle("Notes"), [setTitle]);
  const list = notes.filter((n) => !q || lines(n.html).join(" ").toLowerCase().includes(q.toLowerCase())).sort((a, b) => Number(!!b.pin) - Number(!!a.pin) || b.at - a.at), note = notes.find((n) => n.id === cur);
  const add = () => { const n = { id: "n" + Date.now(), html: "<h2></h2>", at: Date.now() }; put(n); setCur(n.id); setDetail(true); setQ(""); };
  const rm = (n: Note) => { del(n.id); if (cur === n.id) { setCur(list.find((x) => x.id !== n.id)?.id ?? null); setDetail(false); } toast("Note deleted"); };
  return (
    <AppShell className="notes" sideTitle="Notes" sideWidth={250} title="" detail={detail && !!note} onBack={() => setDetail(false)} sideTools={<TB label="New note" onClick={add}><SquarePen size={18} /></TB>}
      sidebar={<><div className="pb-2"><SearchField value={q} onChange={setQ} /></div>{list.map((n) => <Item key={n.id} n={n} on={!compact && n.id === cur} go={() => { setCur(n.id); setDetail(true); }} menu={(e) => showMenu(e, [{ label: n.pin ? "Unpin" : "Pin to top", onClick: () => put({ ...n, pin: !n.pin }) }, { label: "Delete note", danger: true, onClick: () => rm(n) }])} />)}{!list.length && <p className="muted p-3">{q ? "No notes match." : "No notes yet."}</p>}</>}
      tools={note && <><TB label={note.pin ? "Unpin" : "Pin to top"} active={note.pin} onClick={() => put({ ...note, pin: !note.pin })}><Pin size={17} /></TB><TB label="Delete note" onClick={() => rm(note)}><Trash2 size={17} /></TB></>}>
      {note ? <Editor key={note.id} note={note} compact={compact} /> : <Empty title="No note selected"><Btn primary onClick={add}>New note</Btn></Empty>}
    </AppShell>
  );
}
