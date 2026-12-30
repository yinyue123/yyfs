"use client";
import { Archive, FileEdit, Flag, Inbox, Mail as MailIcon, Reply, Send, SquarePen, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { toast, useSettings, useWin } from "@/lib/store";
import { AppShell, Btn, cx, Empty, Row, SearchField, Sheet, TB } from "@/components/ui";

type Box = "inbox" | "sent" | "drafts" | "archive" | "trash";
type Msg = { id: string; box: Box; from: string; addr: string; to: string; subject: string; body: string; at: number; unread?: boolean; flag?: boolean };
const D = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime(), me = "admin@yyfs.local";
const seed: Msg[] = [
  { id: "m1", box: "inbox", from: "Backup Service", addr: "backup@yyfs.local", to: me, subject: "Weekly backup finished", at: D(29, 6, 12), unread: true, body: "The weekly backup finished without errors.\n\nFiles copied: 1,284\nTime taken: 42 minutes\n\nThe next backup runs on Tuesday at 05:30.\n\nThis is a sample message." },
  { id: "m2", box: "inbox", from: "Mina Okafor", addr: "mina@example.com", to: me, subject: "Photos from the lake", at: D(28, 19, 40), unread: true, flag: true, body: "Hi,\n\nI finally went through the photos from the lake. The ones from the second morning are the best of the lot, with the mist still on the water.\n\nCan I put them straight on your server, or should I bring a drive over on Sunday?\n\nMina" },
  { id: "m3", box: "inbox", from: "Storage Monitor", addr: "monitor@yyfs.local", to: me, subject: "Drive check: all healthy", at: D(27, 8), body: "All four drives passed their monthly check.\n\nThis is a sample message." },
  { id: "m4", box: "inbox", from: "Jonas Weber", addr: "jonas@example.com", to: me, subject: "Re: Film night", at: D(26, 21, 5), body: "Friday works. I will bring the popcorn, you bring the server.\n\nIs the projector still at your place?\n\nJonas" },
  { id: "m5", box: "inbox", from: "Priya Nair", addr: "priya@example.com", to: me, subject: "Budget sheet", at: D(22, 11, 30), body: "I added the March figures to the household budget. Could you check the transport row? It looks high to me.\n\nPriya" },
  { id: "m6", box: "sent", from: "Me", addr: me, to: "jonas@example.com", subject: "Film night", at: D(26, 18), body: "Are you free on Friday? I have a few things lined up on the big screen." },
];
const useMail = create<{ msgs: Msg[]; put: (m: Msg) => void; del: (id: string) => void }>()(persist((set) => ({ msgs: seed, put: (m) => set((s) => ({ msgs: s.msgs.some((x) => x.id === m.id) ? s.msgs.map((x) => (x.id === m.id ? m : x)) : [m, ...s.msgs] })), del: (id) => set((s) => ({ msgs: s.msgs.filter((x) => x.id !== id) })) }), { name: "yyfs-mail" }));
const BOXES: [Box, string, typeof Inbox][] = [["inbox", "Inbox", Inbox], ["drafts", "Drafts", FileEdit], ["sent", "Sent", Send], ["archive", "Archive", Archive], ["trash", "Trash", Trash2]];
const hue = (s: string) => [...s].reduce((a, c) => a + c.charCodeAt(0) * 7, 0) % 360;
const when = (t: number) => { const d = new Date(t); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: !useSettings.getState().clock24 }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short" }); };
const Avatar = ({ name }: { name: string }) => <span className="avatar" style={{ background: `linear-gradient(180deg, oklch(72% .12 ${hue(name)}), oklch(56% .14 ${hue(name)}))` }}>{name.split(" ").map((w) => w[0]).slice(0, 2).join("")}</span>;

function Compose({ init, close }: { init: Msg; close: () => void }) {
  const { put, del } = useMail(), [m, set] = useState(init), [bad, setBad] = useState("");
  const f = (k: "to" | "subject" | "body") => ({ value: m[k], onChange: (e: { target: { value: string } }) => { set({ ...m, [k]: e.target.value }); setBad(""); } });
  const has = () => m.to.trim() || m.subject.trim() || (m.body.trim() && m.body !== init.body);
  const quit = () => { if (has()) { put({ ...m, at: Date.now() }); toast("Saved to Drafts"); } close(); };
  const send = () => { if (!/^\S+@\S+\.\S+$/.test(m.to.trim())) return setBad("Enter a full email address, such as name@example.com."); put({ ...m, to: m.to.trim(), box: "sent", at: Date.now() }); toast("Moved to Sent. Real delivery starts once the mail server is connected."); close(); };
  return <Sheet title={init.subject.startsWith("Re:") ? "Reply" : "New message"} onClose={quit}><div className="compose"><label>To<input type="email" {...f("to")} aria-invalid={!!bad} /></label>{bad && <p className="err" role="alert">{bad}</p>}<label>Subject<input {...f("subject")} /></label><textarea {...f("body")} aria-label="Message" rows={9} /></div>
    <div className="sheet-acts">{init.subject || init.to ? <Btn danger onClick={() => { del(m.id); close(); }}>Discard</Btn> : null}<Btn onClick={quit}>Close</Btn><Btn primary onClick={send}>Send</Btn></div></Sheet>;
}
export default function Mail() {
  const { compact, setTitle } = useWin(), { msgs, put, del } = useMail(), [box, setBox] = useState<Box>("inbox"), [cur, setCur] = useState<string | null>(null), [detail, setDetail] = useState(true), [q, setQ] = useState(""), [draft, setDraft] = useState<Msg | null>(null);
  const unread = msgs.filter((m) => m.box === "inbox" && m.unread).length;
  useEffect(() => setTitle("Mail"), [setTitle]);
  const list = msgs.filter((m) => m.box === box && (!q || `${m.from} ${m.to} ${m.subject} ${m.body}`.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => b.at - a.at), msg = msgs.find((m) => m.id === cur && m.box === box), label = BOXES.find((b) => b[0] === box)![1];
  const open = (m: Msg) => { if (m.box === "drafts") return setDraft(m); setCur(m.id); if (m.unread) put({ ...m, unread: false }); };
  const blank = (p: Partial<Msg> = {}): Msg => ({ id: "m" + Date.now(), box: "drafts", from: "Me", addr: me, to: "", subject: "", body: "", at: Date.now(), ...p });
  const to = (b: Box) => { if (!msg) return; if (b === "trash" && msg.box === "trash") del(msg.id); else put({ ...msg, box: b }); setCur(null); };
  const reading = compact && !!msg;
  return (
    <>
      <AppShell className="mail" sideTitle="Mailboxes" sideWidth={180} title={reading ? "" : label} subtitle={reading ? undefined : box === "inbox" && unread ? `${unread} unread` : `${list.length} ${list.length === 1 ? "message" : "messages"}`} detail={detail} onBack={() => (reading ? setCur(null) : setDetail(false))}
        sidebar={BOXES.map(([b, l, I]) => <Row key={b} icon={<I size={17} />} active={!compact && b === box} onClick={() => { setBox(b); setCur(null); setDetail(true); }} end={b === "inbox" && unread ? unread : b === "drafts" ? msgs.filter((m) => m.box === "drafts").length || undefined : undefined}>{l}</Row>)}
        tools={<>{msg && <><TB label="Reply" onClick={() => setDraft(blank({ to: msg.box === "sent" ? msg.to : msg.addr, subject: /^re:/i.test(msg.subject) ? msg.subject : "Re: " + msg.subject, body: `\n\n\n${msg.from} wrote:\n${msg.body.split("\n").map((l) => "> " + l).join("\n")}` }))}><Reply size={18} /></TB><TB label="Flag" active={msg.flag} onClick={() => put({ ...msg, flag: !msg.flag })}><Flag size={17} fill={msg.flag ? "currentColor" : "none"} /></TB>{msg.box !== "archive" && <TB label="Archive" onClick={() => to("archive")}><Archive size={17} /></TB>}{msg.box === "trash" && <TB label="Move to Inbox" onClick={() => to("inbox")}><Inbox size={17} /></TB>}<TB label={msg.box === "trash" ? "Delete permanently" : "Move to Trash"} onClick={() => to("trash")}><Trash2 size={17} /></TB></>}{!reading && <TB label="New message" onClick={() => setDraft(blank())}><SquarePen size={18} /></TB>}</>}>
        <div className="mail-split">
          {!reading && <div className="mail-list"><div className="p-2.5 pb-1.5"><SearchField value={q} onChange={setQ} placeholder={`Search ${label}`} /></div>{list.map((m) => <button type="button" key={m.id} className={cx("li", m.id === cur && "on")} onClick={() => open(m)}><span className="li-top"><i className={cx("unread", m.unread && "yes")} /><b className="truncate">{box === "sent" || box === "drafts" ? m.to || "No recipient" : m.from}</b>{m.flag && <Flag size={12} fill="currentColor" className="flag" />}<time>{when(m.at)}</time></span><span className="truncate sub">{m.subject || "No subject"}</span><small>{m.body.trim()}</small></button>)}{!list.length && <p className="muted p-6 text-center">{q ? "No messages match." : `${label} is empty.`}</p>}</div>}
          {(!compact || msg) && <article className="mail-read">{msg ? <><header><Avatar name={msg.from} /><div><b>{msg.from}</b><small>{msg.addr}, to {msg.to}</small></div><time>{new Date(msg.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time></header><h2>{msg.subject || "No subject"}</h2><p>{msg.body}</p></> : <Empty icon={<MailIcon size={42} />} title="No message selected" />}</article>}
        </div>
      </AppShell>
      {draft && <Compose key={draft.id} init={draft} close={() => setDraft(null)} />}
    </>
  );
}
